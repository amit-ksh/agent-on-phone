import { config, publicUrl } from '../config.ts';
import { createTask } from '../agent/tasks.ts';
import { localize } from '../core/language.ts';
import { canJoin } from '../core/limits.ts';
import { legalUrl, TERMS } from '../core/legal.ts';
import { getUser, userByPhone, type User } from '../core/users.ts';
import { audit, newId, now, one, run, tx } from '../db/index.ts';
import { enqueue, registerJob } from '../jobs/queue.ts';
import { heardOnWhatsApp, isJustOpening } from '../notify/whatsapp.ts';
import { parseReply } from '../orchestrator/replies.ts';
import { recordCall, updateCall } from '../voice/calls.ts';
import { twilioClient } from '../voice/twilio.ts';
import { aboutPhone, cleanName, languageOf, readName, readZone } from './person.ts';

/**
 * Getting an account by writing to or calling Agent-O-Phone's number. There is no form, app or password: the phone number is the
 * account.
 *
 * The steps and the yes are fixed rules, not AI. A WhatsApp sender can't be faked, so a yes there is enough. A caller or
 * SMS sender can be, so those numbers are proven by calling them back and having the person press 1.
 */
export type SignupChannel = 'whatsapp' | 'sms' | 'voice';
export interface Signup { phone: string; channel: SignupChannel; step: 'name' | 'agree' | 'city' | 'verify' | 'blocked'; name: string | null; timezone: string | null; language: string; request: string | null; agreed_at: string | null; tries: number; call_id: string | null; created_at: string; updated_at: string }

const KEEP_MS = 24 * 3600_000;
const NEW_PER_HOUR = 40;
/** Calls to numbers that aren't proven yet, so nobody can use Agent-O-Phone to ring strangers. */
const CALLBACKS_PER_NUMBER = 2;
const CALLBACKS_PER_HOUR = 30;

const hourAgo = () => new Date(Date.now() - 3600_000).toISOString();
export const signupOf = (phone: string) => one<Signup>('SELECT * FROM signups WHERE phone = ?', phone);
export const signupOnCall = (callId: string) => one<Signup>('SELECT * FROM signups WHERE call_id = ?', callId);

export function saveSignup(phone: string, f: Partial<Omit<Signup, 'phone' | 'created_at' | 'updated_at'>>) {
  const keys = Object.keys(f);
  run(`UPDATE signups SET ${keys.map((k) => `${k} = ?, `).join('')}updated_at = ? WHERE phone = ?`, ...Object.values(f), now(), phone);
}

/** Someone who never finished is forgotten after a day; someone who said "don't contact me" is remembered for that. */
export const forgetOld = () => run("DELETE FROM signups WHERE step != 'blocked' AND updated_at < ?", new Date(Date.now() - KEEP_MS).toISOString());

/** Starts or restarts a sign-up. Callbacks already made still count. Returns undefined when nobody new can join now. */
export function beginSignup(phone: string, channel: SignupChannel, f: Partial<Signup> = {}): Signup | undefined {
  forgetOld();
  if (!canJoin() || !aboutPhone(phone).ok) return undefined;
  if (!signupOf(phone) && one<{ n: number }>('SELECT COUNT(*) n FROM signups WHERE created_at > ?', hourAgo())!.n >= NEW_PER_HOUR) return undefined;
  run(`INSERT INTO signups (phone, channel, step) VALUES (?,?,'name') ON CONFLICT (phone) DO UPDATE SET channel = excluded.channel, step = 'name', name = NULL, timezone = NULL, request = NULL, agreed_at = NULL, call_id = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`, phone, channel);
  saveSignup(phone, f);
  return signupOf(phone);
}

/** Creates the account. Only for a number that is proven to be theirs. */
export function openAccount(s: Signup, provenBy: 'whatsapp' | 'callback'): User {
  const user = tx(() => {
    if (!s.name || !s.agreed_at) throw new Error('sign-up is not finished');
    if (userByPhone(s.phone)) throw new Error('this number already has an account');
    const id = newId('usr');
    run('INSERT INTO users (id, name, phone, phone_verified_at, timezone, language, channel, consent_json) VALUES (?,?,?,?,?,?,?,?)',
      id, s.name, s.phone, now(), s.timezone ?? 'UTC', s.language, s.channel === 'whatsapp' ? 'whatsapp' : 'sms', JSON.stringify({ terms: TERMS, agreed_at: s.agreed_at, via: s.channel }));
    run('DELETE FROM signups WHERE phone = ?', s.phone);
    return getUser(id)!;
  });
  audit({ userId: user.id, event: 'account.created', actor: 'user', channel: s.channel, detail: { proven_by: provenBy } });
  return user;
}

/* ── By message ─────────────────────────────────────────── */

const WHAT = "I'm Elio, the AI assistant from Agent-O-Phone. I remember things, look things up, email, call and book for you, and I ask before anything that sends, spends or signs up.";
const terms = (name: string) => `Before I start, ${name}:
- I'm an AI, so check what matters.
- I keep what you tell me, to do your jobs. Other people who use Agent-O-Phone never see it.
- I'll message and call you on this number.
- The details: ${legalUrl('privacy')} and ${legalUrl('terms')}

Reply YES to create your account, or NO and I'll forget you.`;

/** Something to do, rather than a hello or a question about Agent-O-Phone. It's done as soon as they have an account. */
const isRequest = (t: string) => t.trim().split(/\s+/).length >= 3 && !isJustOpening(t) && !LEAD.test(t);
const LEAD = /\b(sign (me )?up|signup|register|create (an |my )?account|who (are|is)|what (are|is|can|do)|how (do|does|can)|my name|i'?m\b|i am)\b/i;

/** Answers a message from a number without an account. Returns the reply, or null to stay silent. */
export async function handleStranger(m: { phone: string; text: string; channel: 'whatsapp' | 'sms'; profileName?: string }): Promise<string | null> {
  const text = m.text.trim().slice(0, 1000);
  let s = signupOf(m.phone);
  const say = (t: string, lang = s?.language) => localize(t, lang ?? languageOf(text), { timeoutMs: 5000 });
  if (s?.step === 'blocked') {
    // Only WhatsApp proves it's really them who wants to be contacted again.
    if (m.channel !== 'whatsapp' || !/^\W*start\b/i.test(text)) return null;
    run('DELETE FROM signups WHERE phone = ?', m.phone);
    s = undefined;
  } else if (/^\W*(stop|unsubscribe)\W*$/i.test(text)) { block(m.phone, m.channel); return "Okay, I won't contact this number. Send START on WhatsApp if you change your mind."; }

  if (!s || s.updated_at < new Date(Date.now() - KEEP_MS).toISOString() || s.channel !== m.channel) {
    // A sign-up belongs to one channel: a faked text or call must not finish what was started on WhatsApp.
    // WhatsApp shares the name people chose there, which saves a question.
    const name = cleanName(m.profileName ?? '');
    s = beginSignup(m.phone, m.channel, { language: languageOf(text), request: isRequest(text) ? text : null, ...(name ? { name, step: 'agree' } : {}) });
    if (!s) return say("Hi, I'm Elio, the AI assistant from Agent-O-Phone. Sorry, I can't take new people right now. Please try again another day.");
    const hi = `Hi! ${WHAT}\n\n${s.request ? "I'll start on that as soon as you have an account. It takes a minute, with no app or password." : "Let's set you up. It takes a minute, with no app or password."}`;
    return say(name ? `${hi}\n\n${terms(name)}\n\nWant another name? Just tell me.` : `${hi}\n\nWhat's your name?`);
  }

  if (s.step === 'name') {
    const name = await readName(text);
    if (!name) return say(text ? `${WHAT}\n\nTo start, what's your name?` : "Please type it for now: what's your name?");
    saveSignup(m.phone, { name, step: 'agree' });
    return say(terms(name));
  }
  if (s.step === 'agree') {
    const answer = parseReply(text, 1);
    if (answer?.kind === 'decide' && answer.no.length) { run('DELETE FROM signups WHERE phone = ?', m.phone); return say("Okay, I've forgotten you. Message me any time if you change your mind."); }
    if (answer?.kind === 'decide' && answer.yes.length) {
      saveSignup(m.phone, { agreed_at: now() });
      return say(await placed(m.phone));
    }
    const other = text.length < 60 && !/^\W*(ok|okay|sure|yep|yeah)\W*$/i.test(text) ? await readName(text) : null;
    if (other) { saveSignup(m.phone, { name: other }); return say(terms(other)); }
    return say('Please reply YES to create your account, or NO and I\'ll forget you.');
  }
  if (s.step === 'city') return say(await placed(m.phone, text));
  return say(await verifyByCall(m.phone));
}

/** After the yes: finds the time zone, asking for the city only where a country has several, then finishes. */
async function placed(phone: string, city?: string): Promise<string> {
  const zone = await settleZone(phone, city);
  if (!zone) return city === undefined ? 'Thanks! Which city are you in? I need your time zone for reminders.' : "I don't know that place. Which big city is near you?";
  const s = signupOf(phone)!;
  return s.channel === 'whatsapp' ? welcome(s) : verifyByCall(phone);
}

/** Saves and returns the time zone, or null when the city has to be asked (again). */
export async function settleZone(phone: string, city?: string): Promise<string | null> {
  const { zones } = aboutPhone(phone);
  const zone = zones.length <= 1 ? zones[0] ?? 'UTC' : city ? await readZone(city, zones) : null;
  saveSignup(phone, zone ? { timezone: zone } : { step: 'city' });
  return zone;
}

function welcome(s: Signup): string {
  const user = openAccount(s, 'whatsapp');
  heardOnWhatsApp(user.id);
  return `You're all set, ${user.name}! ${startRequest(user, s) ? "I'm on what you asked. From now on, just" : 'Just'} write or send a voice message, like:
- remind me at 6 PM to call Mom
- we're out of milk
- find a dentist near me that's open on Saturday

Reply CALL ME to talk instead. ${dashboardLine()}`.trim();
}
const dashboardLine = () => (config.PUBLIC_BASE_URL ? `See everything at ${publicUrl('/app')}: sign in with this number.` : '');

export function startRequest(user: User, s: Signup): boolean {
  if (!s.request) return false;
  const task = createTask({ userId: user.id, prompt: s.request, source: s.channel === 'whatsapp' ? 'whatsapp' : 'sms' });
  enqueue('task.ack', { taskId: task.id }, { delaySeconds: 20, maxAttempts: 1 });
  return true;
}

export function block(phone: string, channel: SignupChannel) {
  run("INSERT INTO signups (phone, channel, step) VALUES (?,?,'blocked') ON CONFLICT (phone) DO UPDATE SET step = 'blocked', name = NULL, request = NULL, timezone = NULL, agreed_at = NULL", phone, channel);
}

/** Someone who asked not to be contacted changed their mind. Only from WhatsApp, where the sender is proven. */
export const unblock = (phone: string) => run("DELETE FROM signups WHERE phone = ? AND step = 'blocked'", phone).changes > 0;

/* ── Proving a number by calling it ─────────────────────── */

const USE_WHATSAPP = 'Send me "hi" on WhatsApp at this same number instead: it works right away.';

/** Books the call that proves the number. Returns what to tell them. */
export async function verifyByCall(phone: string, delaySeconds = 3): Promise<string> {
  const s = signupOf(phone)!;
  const recent = one<{ n: number }>("SELECT COUNT(*) n FROM calls WHERE purpose = 'signup' AND direction = 'outbound' AND created_at > ?", hourAgo())!.n;
  saveSignup(phone, { step: 'verify' });
  if (s.tries >= CALLBACKS_PER_NUMBER || recent >= CALLBACKS_PER_HOUR) return `I can't call this number to check it right now. ${USE_WHATSAPP}`;
  saveSignup(phone, { tries: s.tries + 1 });
  enqueue('signup.call', { phone }, { delaySeconds, maxAttempts: 1 });
  return "Last step: I'm calling you now to make sure this is your number. Pick up and press 1.";
}

export const io = { call: (to: string, url: string) => twilioClient().calls.create({ to, from: config.TWILIO_PHONE_NUMBER!, url, timeout: 25, timeLimit: 600 }) };

export function registerSignupJobs() {
  registerJob('signup.call', async ({ phone }: { phone: string }) => {
    if (signupOf(phone)?.step !== 'verify' || userByPhone(phone)) return;
    const callId = recordCall({ direction: 'outbound', purpose: 'signup' });
    saveSignup(phone, { call_id: callId });
    try {
      const call = await io.call(phone, publicUrl(`/voice/signup?call=${callId}`));
      updateCall(callId, { call_sid: call.sid, status: 'queued' });
    } catch (e) { updateCall(callId, { status: 'failed' }); throw e; }
  });
}

/** They pressed 1 on that call: the number is theirs, so the account opens and the same call goes on as theirs. */
export function provenByCall(callId: string): { user: User; started: boolean } | undefined {
  const s = signupOnCall(callId);
  if (s?.step !== 'verify' || !canJoin()) return undefined;
  const user = openAccount(s, 'callback');
  run("UPDATE calls SET user_id = ?, purpose = 'intake' WHERE id = ? AND user_id IS NULL", user.id, callId);
  return { user, started: startRequest(user, s) };
}
