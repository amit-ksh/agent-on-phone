import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { config } from '../config.ts';
import { ApiError } from '../core/errors.ts';
import { getUser, userByPhone } from '../core/users.ts';
import { audit, now, one, run } from '../db/index.ts';
import { codeToPhone } from '../notify/index.ts';
import { sendMessage, twilioClient } from '../voice/twilio.ts';

/**
 * Setting or changing the phone number that approvals and codes go to.
 *
 * Whoever controls this number can approve things, so reaching the dashboard is not enough to change it:
 *  1. a code goes to the current number, by message or by a call;
 *  2. then a call to the new number reads out a second code. That proves it works, so a typo can't lock the user out.
 */
const TTL_MS = 10 * 60_000;
const TRIES = 3;
const PER_HOUR = 6;
const GAP_MS = 20_000;

interface Change { phone: string; step: 'current' | 'new'; hash: string; expires: number; tries: number; sent: number[] }
const key = (userId: string) => `phone-change:${userId}`;
const load = (userId: string): Change | undefined => { const r = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', key(userId)); return r && JSON.parse(r.value); };
const save = (userId: string, c: Change) => run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key(userId), JSON.stringify(c));
const hashOf = (userId: string, c: Pick<Change, 'phone' | 'step'>, code: string) => createHmac('sha256', config.API_KEY_PEPPER).update(`phone:${userId}:${c.step}:${c.phone}:${code}`).digest('hex');
const ending = (phone: string) => phone.slice(-4);

/** Reads a code out on a plain call: it works for any number, without WhatsApp or SMS set up. */
async function speakCode(to: string, code: string) {
  const digits = [...code].join(', ');
  await twilioClient().calls.create({
    to, from: config.TWILIO_PHONE_NUMBER!, timeout: 25,
    twiml: `<Response><Pause length="1"/><Say>Hi, this is Elio from Agent-O-Phone. Your code is ${digits}. Again, ${digits}. Enter it in your dashboard. If you didn't ask for this, ignore this call. Goodbye.</Say></Response>`,
  });
}
export const io = { message: codeToPhone, call: speakCode, notice: (to: string, text: string) => sendMessage(to, text, config.MESSAGE_CHANNEL) };

async function sendCode(userId: string, step: Change['step'], phone: string, via: 'message' | 'call', use: typeof io) {
  const t = Date.now();
  const sent = (load(userId)?.sent ?? []).filter((x) => x > t - 3600_000);
  if (step === 'current' && sent.length && t - sent.at(-1)! < GAP_MS) throw new ApiError(429, 'too_soon', 'A code was just sent. Wait a few seconds before asking for another.');
  if (sent.length >= PER_HOUR) throw new ApiError(429, 'too_many_codes', 'Too many codes this hour. Try again later.');
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  save(userId, { phone, step, hash: hashOf(userId, { phone, step }, code), expires: t + TTL_MS, tries: 0, sent: [...sent, t] });
  try {
    if (step === 'new') await use.call(phone, code);
    else if (via === 'call') await use.call(getUser(userId)!.phone!, code);
    else await use.message(userId, `Agent-O-Phone: ${code} is your code to move your account to the number ending ${ending(phone)}. If you didn't ask for this, don't share it: someone may be trying to take over your account.`, code);
  } catch {
    throw new ApiError(502, 'not_sent', step === 'new' ? "I couldn't call that number. Check it and try again." : via === 'call' ? "I couldn't call your current number. Try a message instead." : 'The code couldn\'t be sent. Try "Call me with the code" instead.');
  }
  return { step, ending: ending(step === 'new' ? phone : getUser(userId)!.phone!) };
}

/** Starts a change. Returns which number the code went to. */
export async function startPhoneChange(userId: string, phone: string, via: 'message' | 'call' = 'message', use = io) {
  if (!/^\+[1-9]\d{6,14}$/.test(phone)) throw new ApiError(400, 'bad_phone', "That number isn't complete.");
  const user = getUser(userId)!;
  if (user.phone === phone && user.phone_verified_at) throw new ApiError(409, 'same_phone', "That's already your number.");
  return sendCode(userId, user.phone && user.phone_verified_at ? 'current' : 'new', phone, via, use);
}

/** Checks a code. After the current number's code comes the new number's; after that one, the number changes. */
export async function confirmPhoneChange(userId: string, code: string, use = io) {
  const c = load(userId);
  if (!c?.hash || c.expires < Date.now()) throw new ApiError(400, 'code_expired', 'That code has expired. Start again.');
  if (c.tries >= TRIES) throw new ApiError(429, 'code_locked', 'Too many wrong codes. Start again.');
  if (!/^\d{6}$/.test(code) || !timingSafeEqual(Buffer.from(c.hash), Buffer.from(hashOf(userId, c, code)))) {
    save(userId, { ...c, tries: c.tries + 1 });
    audit({ userId, event: 'phone.code_wrong', actor: 'user', channel: 'dashboard' });
    throw new ApiError(400, 'code_wrong', "That code doesn't match. Check it and try again.");
  }
  if (c.step === 'current') return { done: false as const, ...(await sendCode(userId, 'new', c.phone, 'call', use)) };

  // Said only now that they have proven the number is theirs, so nobody can use this to find out who has an account.
  const other = userByPhone(c.phone);
  if (other && other.id !== userId) throw new ApiError(409, 'phone_in_use', 'That number already has its own Agent-O-Phone account. Sign in with it instead.');
  const old = getUser(userId)!.phone;
  save(userId, { ...c, hash: '', expires: 0 }); // one use; `sent` stays for the hourly limit
  run('UPDATE users SET phone = ?, phone_verified_at = ? WHERE id = ?', c.phone, now(), userId);
  // Nothing opened with the old number carries over.
  run('DELETE FROM kv WHERE key IN (?, ?, ?)', `wa-in:${userId}`, `wa-nudge:${userId}`, `dash-code:${userId}`);
  run("DELETE FROM kv WHERE key LIKE 'dash-unlock:%' AND json_extract(value, '$.userId') = ?", userId);
  run("UPDATE asks SET status = 'closed' WHERE user_id = ?", userId);
  run('DELETE FROM signups WHERE phone = ?', c.phone);
  audit({ userId, event: 'phone.changed', actor: 'user', channel: 'dashboard', detail: { ending: ending(c.phone) } });
  if (old && old !== c.phone) await use.notice(old, `Agent-O-Phone: your account now uses the number ending ${ending(c.phone)}. This number won't get approvals any more.`).catch(() => {});
  return { done: true as const };
}
