import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { audit, now, one, run } from '../db/index.ts';
import { ApiError } from './errors.ts';
import { OWNER_ID, userByPhone } from './users.ts';

/**
 * Who is using the dashboard. People sign in with the phone number they use with Agent-O-Phone: a code goes to that phone, and
 * the browser gets a cookie. Every dashboard request then works for that one user; nothing in a request can name another.
 */
declare module 'fastify' { interface FastifyRequest { userId: string } }

const CODE_TTL_MS = 10 * 60_000;
const SESSION_MS = 30 * 24 * 3600_000;
const TRIES = 3;
const PER_HOUR = 5;
const GAP_MS = 20_000;
/** Everyone together, so nobody can use the form to send thousands of messages. */
const ALL_PER_HOUR = 100;
const COOKIE = 'aop_session';

interface Code { hash: string; expires: number; tries: number; sent: number[] }
const read = <T>(key: string): T | undefined => { const r = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', key); return r && (JSON.parse(r.value) as T); };
const write = (key: string, value: unknown) => run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
const codeKey = (phone: string) => `signin:${phone}`;
const hashCode = (phone: string, code: string) => createHmac('sha256', config.API_KEY_PEPPER).update(`signin:${phone}:${code}`).digest('hex');
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const lastHour = (sent: number[] = []) => sent.filter((t) => t > Date.now() - 3600_000);

export type SendCode = (userId: string, phone: string, code: string, via: 'message' | 'call') => Promise<void>;

/** Sends a sign-in code. The answer is the same whether or not the number has an account, so nobody can find out who does. */
export function startSignIn(phone: string, via: 'message' | 'call', send: SendCode) {
  if (!/^\+[1-9]\d{6,14}$/.test(phone)) throw new ApiError(400, 'bad_phone', "That number isn't complete.");
  const t = Date.now();
  const sent = lastHour(read<Code>(codeKey(phone))?.sent);
  if (sent.length && t - sent.at(-1)! < GAP_MS) throw new ApiError(429, 'too_soon', 'A code was just sent. Wait a few seconds before asking for another.');
  if (sent.length >= PER_HOUR) throw new ApiError(429, 'too_many_codes', 'Too many codes this hour. Try again later.');
  const all = lastHour(read<number[]>('signin-all'));
  if (all.length >= ALL_PER_HOUR) throw new ApiError(429, 'too_many_codes', "I can't send more codes right now. Try again in a while.");
  write('signin-all', [...all, t]);
  run("DELETE FROM kv WHERE key LIKE 'signin:%' AND json_extract(value, '$.expires') < ?", t - 3600_000);

  const user = userByPhone(phone);
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  write(codeKey(phone), { hash: user ? hashCode(phone, code) : '', expires: t + CODE_TTL_MS, tries: 0, sent: [...sent, t] } satisfies Code);
  if (user) void send(user.id, phone, code, via).catch((e) => console.error(`[sign-in] code to user ${user.id} failed:`, (e as Error).message));
}

/** Swaps the code for a session. */
export function confirmSignIn(phone: string, code: string): { token: string; userId: string } {
  const c = read<Code>(codeKey(phone));
  if (!c || c.expires < Date.now()) throw new ApiError(400, 'code_expired', 'That code has expired. Ask for a new one.');
  if (c.tries >= TRIES) throw new ApiError(429, 'code_locked', 'Too many wrong codes. Ask for a new one.');
  const user = userByPhone(phone);
  if (!user || !c.hash || !/^\d{6}$/.test(code) || !timingSafeEqual(Buffer.from(c.hash), Buffer.from(hashCode(phone, code)))) {
    write(codeKey(phone), { ...c, tries: c.tries + 1 });
    if (user) audit({ userId: user.id, event: 'signin.code_wrong', actor: 'user', channel: 'dashboard' });
    throw new ApiError(400, 'code_wrong', "That code doesn't match. Check it and try again.");
  }
  write(codeKey(phone), { ...c, hash: '', expires: 0 }); // one use; `sent` stays for the hourly limit
  const token = randomBytes(32).toString('base64url');
  run('DELETE FROM sessions WHERE expires_at < ?', now());
  run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)', hashToken(token), user.id, new Date(Date.now() + SESSION_MS).toISOString());
  audit({ userId: user.id, event: 'signin.done', actor: 'user', channel: 'dashboard' });
  return { token, userId: user.id };
}

const cookieOf = (req: FastifyRequest) => (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

/** Can't be read by scripts, isn't sent from other sites, and only travels encrypted outside this computer. */
export const sessionCookie = (req: FastifyRequest, token: string | null) =>
  `${COOKIE}=${token ?? ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? SESSION_MS / 1000 : 0}${req.protocol === 'https' || config.NODE_ENV === 'production' ? '; Secure' : ''}`;

export function endSession(req: FastifyRequest) {
  const token = cookieOf(req);
  if (!token) return;
  run('DELETE FROM push_devices WHERE session_hash = ?', hashToken(token)); // no more notifications on this device
  run('DELETE FROM sessions WHERE token_hash = ?', hashToken(token));
}
/** This browser's session, or null when the owner's own setup opened the dashboard. */
export const sessionOf = (req: FastifyRequest) => { const token = cookieOf(req); return token ? hashToken(token) : null; };
/** Signs a user out everywhere else, for example when their number changes. */
export const endOtherSessions = (req: FastifyRequest) => run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', req.userId, hashToken(cookieOf(req) ?? ''));

/**
 * The user behind a dashboard request, or undefined. A session always wins. The owner's own setup (DASHBOARD_TOKEN,
 * added by the local dev server) only counts when there is no session, and an ended session is never replaced by it.
 */
export function whoIs(req: FastifyRequest): string | undefined {
  const token = cookieOf(req);
  if (token) return one<{ user_id: string }>('SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?', hashToken(token), now())?.user_id;
  if (!config.DASHBOARD_TOKEN) return config.NODE_ENV === 'test' ? OWNER_ID : undefined;
  const a = Buffer.from(String(req.headers['x-dashboard-token'] ?? '')), b = Buffer.from(config.DASHBOARD_TOKEN);
  return a.length === b.length && timingSafeEqual(a, b) ? OWNER_ID : undefined;
}
