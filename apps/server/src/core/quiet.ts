import { one } from '../db/index.ts';
import type { User } from './users.ts';

/** Quiet hours: nothing that can wait buzzes the user's phone between these times, in their own time zone. */
export interface QuietHours { from: string; to: string }
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const validQuietHours = (q: unknown): q is QuietHours => { const x = q as QuietHours; return !!x && TIME.test(x.from) && TIME.test(x.to) && x.from !== x.to; };
export const validTimeZone = (tz: string) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

/** Seconds until quiet hours end, or 0 if it isn't quiet now. */
export function quietFor(u: Pick<User, 'quiet_hours_json' | 'timezone'>, at = new Date()): number {
  const q = u.quiet_hours_json ? (JSON.parse(u.quiet_hours_json) as QuietHours) : null;
  if (!validQuietHours(q)) return 0;
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: validTimeZone(u.timezone) ? u.timezone : 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  const t = minutes(clock), from = minutes(q.from), to = minutes(q.to);
  const quiet = from < to ? t >= from && t < to : t >= from || t < to;
  return quiet ? ((to - t + 1440) % 1440) * 60 - at.getUTCSeconds() : 0;
}

const AWAKE_MS = 30 * 60_000;
/** Someone who just gave Agent-O-Phone a task is awake, so its result can come right away. */
export function awakeNow(userId: string) {
  const since = new Date(Date.now() - AWAKE_MS).toISOString();
  return !!one("SELECT 1 FROM tasks WHERE user_id = ? AND source IN ('whatsapp','sms','voice','dashboard','email') AND created_at > ?", userId, since)
    || (one<{ value: string }>('SELECT value FROM kv WHERE key = ?', `wa-in:${userId}`)?.value ?? '') > since;
}
export const holdFor = (u: User) => (awakeNow(u.id) ? 0 : quietFor(u));
