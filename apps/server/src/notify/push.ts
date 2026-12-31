import { createHash } from 'node:crypto';
import { generateVAPIDKeys, sendNotification } from 'web-push';
import { z } from 'zod';
import { config } from '../config.ts';
import { ApiError } from '../core/errors.ts';
import { localize } from '../core/language.ts';
import { getUser } from '../core/users.ts';
import { all, now, one, run, tx } from '../db/index.ts';

/**
 * Notifications on the devices where someone turned them on. They only say that something is waiting: a notification
 * can't approve anything, and never carries a code or a sign-in link. They come on top of the message, never instead.
 */

/** The push services browsers use. Any other address is refused, so nobody can make Agent-O-Phone call a server of theirs. */
const SERVICES = [/^fcm\.googleapis\.com$/, /^([\w-]+\.)*push\.services\.mozilla\.com$/, /^([\w-]+\.)+notify\.windows\.com$/, /^([\w-]+\.)*push\.apple\.com$/];
const isService = (raw: string) => { try { const u = new URL(raw); return u.protocol === 'https:' && !u.port && !u.username && SERVICES.some((s) => s.test(u.hostname)); } catch { return false; } };
const key = (n: number) => z.string().regex(/^[\w-]+={0,2}$/).refine((k) => Buffer.from(k, 'base64url').length === n);
const Device = z.object({ endpoint: z.string().max(1000).refine(isService), keys: z.object({ p256dh: key(65), auth: key(16) }) });
const MAX_DEVICES = 10;
/** How long an undelivered notification is worth keeping, in seconds. */
const KEEP_S = 6 * 3600;

type Sub = z.infer<typeof Device>;
export type SendPush = (to: Sub, payload: string, topic: string) => Promise<unknown>;
let send: SendPush = (to, payload, topic) => sendNotification(to, payload, { vapidDetails: { subject: contact()!, ...keys() }, TTL: KEEP_S, urgency: 'high', topic, timeout: 10_000 });
export const setPushSender = (s: SendPush) => { send = s; };

/** Push services want to know whom to write to when something is wrong. */
const contact = () => (config.SUPPORT_EMAIL ? `mailto:${config.SUPPORT_EMAIL}` : config.PUBLIC_BASE_URL?.startsWith('https://') ? config.PUBLIC_BASE_URL : undefined);
/** Made on first use and kept: with new ones, every device would have to turn notifications on again. */
function keys(): { publicKey: string; privateKey: string } {
  const row = one<{ value: string }>("SELECT value FROM kv WHERE key = 'push_keys'");
  if (row) return JSON.parse(row.value) as { publicKey: string; privateKey: string };
  const fresh = generateVAPIDKeys();
  run("INSERT INTO kv (key, value) VALUES ('push_keys', ?)", JSON.stringify(fresh));
  return fresh;
}
export const pushKey = () => (contact() ? keys().publicKey : null);

const topicOf = (tag: string) => createHash('sha256').update(tag).digest('base64url').slice(0, 32);
interface Row { endpoint: string; p256dh: string; auth: string }

async function deliver(rows: Row[], n: { title: string; body: string; url: string; tag: string }): Promise<number> {
  const payload = JSON.stringify(n);
  const sent = await Promise.all(rows.map(async (r) => {
    try { await send({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, payload, topicOf(n.tag)); return true; }
    catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) run('DELETE FROM push_devices WHERE endpoint = ?', r.endpoint); // turned off in the browser
      else console.warn(`[push] not delivered (${status ?? (e as Error).message})`);
      return false;
    }
  }));
  return sent.filter(Boolean).length;
}

/** Notifies the devices of someone that are still signed in. Returns how many it reached. */
export async function pushUser(userId: string, n: { body: string; url: string; tag: string }): Promise<number> {
  const rows = all<Row>('SELECT endpoint, p256dh, auth FROM push_devices WHERE user_id = ? AND (session_hash IS NULL OR session_hash IN (SELECT token_hash FROM sessions WHERE user_id = ? AND expires_at > ?))', userId, userId, now());
  const user = getUser(userId);
  if (!user || !rows.length || !contact()) return 0;
  return deliver(rows, { ...n, title: user.assistant_name, body: (await localize(n.body, user.language)).slice(0, 300) });
}

/**
 * Turns notifications on for one device, and shows one so people see that it works. `again` is sent each time the
 * dashboard opens on a device that had them on, so they go on after signing in again; it never turns on anything new.
 */
export async function addDevice(userId: string, sessionHash: string | null, raw: unknown, again = false): Promise<boolean> {
  const d = Device.safeParse(raw);
  if (!d.success || !contact()) throw new ApiError(400, 'bad_device', "Notifications don't work in this browser.");
  const { endpoint, keys: k } = d.data;
  if (again && !one('SELECT 1 FROM push_devices WHERE endpoint = ? AND user_id = ?', endpoint, userId)) return false;
  tx(() => {
    run('DELETE FROM push_devices WHERE endpoint = ?', endpoint); // whoever used this browser before
    run('INSERT INTO push_devices (endpoint, user_id, p256dh, auth, session_hash) VALUES (?,?,?,?,?)', endpoint, userId, k.p256dh, k.auth, sessionHash);
    run('DELETE FROM push_devices WHERE user_id = ? AND endpoint NOT IN (SELECT endpoint FROM push_devices WHERE user_id = ? ORDER BY seen_at DESC, rowid DESC LIMIT ?)', userId, userId, MAX_DEVICES);
  });
  if (again) return true;
  const user = getUser(userId)!;
  const body = await localize("You'll see a notification like this when something needs your yes.", user.language);
  if (await deliver([{ endpoint, ...k }], { title: user.assistant_name, body, url: '/app', tag: 'hello' })) return true;
  run('DELETE FROM push_devices WHERE endpoint = ?', endpoint);
  throw new ApiError(502, 'not_delivered', "I couldn't send a notification to this device. Please try again in a minute.");
}

export const removeDevice = (userId: string, endpoint: string) => { run('DELETE FROM push_devices WHERE endpoint = ? AND user_id = ?', endpoint, userId); };
