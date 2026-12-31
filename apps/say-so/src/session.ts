import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from './config.ts';
import { ask } from './connectors.ts';
import { elio } from './services.ts';

/**
 * Signing in is Agent-O-Phone's own: the same six-digit code, sent by it and checked by it. This agent never sees who
 * else has an account there, and only lets in the one person it works for.
 */
const sign = (what: string) => createHmac('sha256', config.secret).update(what).digest('base64url');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const COOKIE = 'say_so', DAYS = 30;

export const cookieFor = () => { const until = String(Date.now() + DAYS * 86_400_000); return `${COOKIE}=${until}.${sign(`session:${until}`)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DAYS * 86_400}`; };
export const noCookie = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
export function signedIn(cookies = ''): boolean {
  const [until = '', mac = ''] = (cookies.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '').split('.');
  return !!config.secret && Number(until) > Date.now() && same(mac, sign(`session:${until}`));
}

export async function sendCode(phone: string, via: string): Promise<string | null> {
  // The answer is the same for every number, so nobody learns whose agent this is.
  if (phone !== config.ownerPhone) return null;
  const r = await elio.sendCode(phone, via === 'call' ? 'call' : 'message');
  return r.ok ? null : ((await r.json().catch(() => ({}))) as { error?: string }).error ?? 'A code could not be sent. Try again in a minute.';
}
export async function checkCode(phone: string, code: string): Promise<string | null> {
  if (phone !== config.ownerPhone || !/^\d{6}$/.test(code)) return "That code doesn't match. Check it and try again.";
  const r = await elio.checkCode(phone, code);
  return r.ok ? null : ((await r.json().catch(() => ({}))) as { error?: string }).error ?? "That code doesn't match.";
}
export const canSignIn = () => ask('agent-o-phone', '/health', { timeoutMs: 8000 }).then(() => true, () => false);

/** Where Elio reports an answer. The address can't be guessed, and what is sent there is never believed, only looked up. */
export const callbackFor = (note: string) => (config.publicUrl && config.secret ? `${config.publicUrl}/hooks/elio/${note}/${sign(`hook:${note}`)}` : undefined);
export const isCallback = (note: string, mac: string) => !!config.secret && same(mac, sign(`hook:${note}`));
