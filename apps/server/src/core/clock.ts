import { z } from 'zod';
import type { User } from './users.ts';
import { validTimeZone } from './quiet.ts';

/** When a job runs. AI only picks one of these shapes; every date is worked out here, in the user's own time zone. */
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const times = z.preprocess((v) => (typeof v === 'string' ? [v] : v), z.array(HHMM).min(1).max(6));
export const When = z.discriminatedUnion('type', [
  z.object({ type: z.literal('once'), at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/) }),
  z.object({
    type: z.literal('every'), unit: z.enum(['hour', 'day', 'week', 'month', 'year']), at: times.optional(),
    days: z.array(z.enum(WEEKDAYS)).min(1).max(7).optional(), day: z.number().int().min(1).max(31).optional(), month: z.number().int().min(1).max(12).optional(), until: DAY.optional(),
  }),
  /** Some days before a date Agent-O-Phone knows: a bill, a birthday, an expiry. */
  z.object({ type: z.literal('before'), days: z.number().int().min(0).max(90), kinds: z.array(z.string().max(30)).max(8).optional(), names: z.array(z.string().max(120)).max(10).optional(), at: times.optional() }),
  /** When a matching email arrives in the user's Gmail. */
  z.object({ type: z.literal('email'), from: z.string().max(120).optional(), about: z.string().max(120).optional() }).refine((w) => w.from || w.about, 'say who from or what about'),
]);
export type When = z.infer<typeof When>;

/** Countries with one time zone, for users who haven't set theirs. */
const ZONE_OF: Array<[prefix: string, zone: string]> = [['+91', 'Asia/Kolkata'], ['+44', 'Europe/London'], ['+971', 'Asia/Dubai'], ['+65', 'Asia/Singapore'], ['+49', 'Europe/Berlin'], ['+33', 'Europe/Paris'], ['+34', 'Europe/Madrid'], ['+39', 'Europe/Rome'], ['+31', 'Europe/Amsterdam'], ['+81', 'Asia/Tokyo'], ['+92', 'Asia/Karachi'], ['+880', 'Asia/Dhaka'], ['+94', 'Asia/Colombo'], ['+977', 'Asia/Kathmandu']];
export function zoneOf(u: Pick<User, 'timezone' | 'phone'>): string {
  if (u.timezone && u.timezone !== 'UTC' && validTimeZone(u.timezone)) return u.timezone;
  return ZONE_OF.find(([p]) => u.phone?.startsWith(p))?.[1] ?? 'UTC';
}

const pad = (n: number) => String(n).padStart(2, '0');
/** The date and time on the user's clock: { day: '2026-12-23', time: '17:40', weekday: 'wed' }. */
export function localTime(zone: string, at = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, weekday: p.weekday!.toLowerCase().slice(0, 3) as (typeof WEEKDAYS)[number] };
}
export const today = (zone: string, at = new Date()) => localTime(zone, at).day;

const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number) => new Date(utc(day) + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / 86_400_000);
export const isDay = (s: unknown): s is string => typeof s === 'string' && DAY.safeParse(s).success && !Number.isNaN(utc(s)) && new Date(utc(s)).toISOString().startsWith(s);
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** The same day some months later; the 31st becomes the last day of a shorter month. */
export function addMonths(day: string, n: number, keepDay = Number(day.slice(8))): string {
  const months = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 + n;
  const y = Math.floor(months / 12), m = (months % 12) + 1;
  return `${y}-${pad(m)}-${pad(Math.min(keepDay, lastDay(y, m)))}`;
}

/**
 * The dates of the next two weeks, so AI looks a weekday up instead of counting: 'sun 2026-12-27, mon 2026-12-28, ...'.
 * The first seven are kept apart: "on Friday" is the coming one, and in one long list the later one was picked at times.
 */
export function comingDays(zone: string, from = new Date()): string {
  const first = localTime(zone, from), start = WEEKDAYS.indexOf(first.weekday);
  const days = Array.from({ length: 14 }, (_, i) => `${WEEKDAYS[(start + i + 1) % 7]} ${addDays(first.day, i + 1)}`);
  return `${days.slice(0, 7).join(', ')} (a weekday said alone, like "on Friday", is the one in this list); the week after that: ${days.slice(7).join(', ')}`;
}

/** A time on the user's clock as a UTC timestamp. A time skipped by daylight saving moves on by an hour. */
export function toUtc(day: string, time: string, zone: string): string {
  const want = Date.parse(`${day}T${time}:00Z`);
  let t = want;
  for (let i = 0; i < 2; i++) { const l = localTime(zone, new Date(t)); t += want - Date.parse(`${l.day}T${l.time}:00Z`); }
  return new Date(t).toISOString();
}

export const DEFAULT_TIME = '09:00';
/** The next time after `after`, or null if there is none. Jobs that react to email have no time of their own. */
export function nextTime(w: When, zone: string, after = new Date()): string | null {
  const from = after.toISOString();
  if (w.type === 'email') return null;
  if (w.type === 'once') { const t = toUtc(w.at.slice(0, 10), w.at.slice(11), zone); return t > from ? t : null; }
  if (w.type === 'every' && w.unit === 'hour') { const t = new Date(after.getTime() + 3600_000); return w.until && today(zone, t) > w.until ? null : t.toISOString(); }
  const start = localTime(zone, after);
  const at = [...(w.at ?? [DEFAULT_TIME])].sort();
  for (let i = 0; i <= 366 * 4 + 1; i++) {
    const day = addDays(start.day, i);
    if (w.type === 'every') {
      if (w.until && day > w.until) return null;
      const [y, m, d] = day.split('-').map(Number) as [number, number, number];
      const weekday = WEEKDAYS[(new Date(utc(day)).getUTCDay() + 6) % 7]!;
      const dayOfMonth = Math.min(w.day ?? 1, lastDay(y, m));
      if (w.unit === 'week' && !(w.days ?? ['mon']).includes(weekday)) continue;
      if (w.unit === 'day' && w.days && !w.days.includes(weekday)) continue;
      if (w.unit === 'month' && d !== dayOfMonth) continue;
      if (w.unit === 'year' && (m !== (w.month ?? 1) || d !== dayOfMonth)) continue;
    }
    for (const time of at) { const t = toUtc(day, time, zone); if (t > from) return t; }
  }
  return null;
}

export const clock = (t: string) => { const h = Number(t.slice(0, 2)); return `${h % 12 || 12}:${t.slice(3)} ${h < 12 ? 'AM' : 'PM'}`; };
const and = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`);
export const sayDay = (day: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(utc(day))).replace(',', '');
/** 'today at 6:00 PM', 'tomorrow at 9:00 AM', 'on Fri 1 Jan 2027 at 9:00 AM'. */
export function sayTime(iso: string, zone: string, from = new Date()): string {
  const t = localTime(zone, new Date(iso)), gap = daysBetween(today(zone, from), t.day);
  return `${gap === 0 ? 'today' : gap === 1 ? 'tomorrow' : `on ${sayDay(t.day)}`} at ${clock(t.time)}`;
}
/** They said "on Friday" and AI picked a Thursday: the nearest Friday still to come is meant. */
export function onSaidDay(w: When, said: string, zone: string, from = new Date()): When {
  if (w.type !== 'once') return w;
  const days = new Set([...said.matchAll(/\b(?:on|this|next|coming)\s+(mon|tue|wed|thu|fri|sat|sun)(?:s|nes|rs|ur)?(?:day)?\b/gi)].map((m) => m[1]!.toLowerCase()));
  if (days.size !== 1) return w;
  const want = WEEKDAYS.indexOf([...days][0] as (typeof WEEKDAYS)[number]), day = w.at.slice(0, 10), time = w.at.slice(10);
  const off = (want - (new Date(utc(day)).getUTCDay() + 6) % 7 + 7) % 7;
  if (!isDay(day) || !off) return w;
  const near = addDays(day, off > 3 ? off - 7 : off);
  return { ...w, at: `${toUtc(near, time.slice(1), zone) > from.toISOString() ? near : addDays(near, 7)}${time}` };
}
const NAMES = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
/** The schedule in plain words, always written by code so the user sees what will really happen. */
export function sayWhen(w: When, zone: string, from = new Date()): string {
  const at = and((w.type === 'every' || w.type === 'before' ? w.at ?? [DEFAULT_TIME] : []).map(clock));
  switch (w.type) {
    case 'once': return sayTime(toUtc(w.at.slice(0, 10), w.at.slice(11), zone), zone, from);
    case 'before': return `${w.days === 0 ? 'on the day' : `${w.days} ${w.days === 1 ? 'day' : 'days'} before`}${w.names?.length ? ` (${and(w.names)})` : ''}, at ${at}`;
    case 'email': return `when an email arrives${w.from ? ` from ${w.from}` : ''}${w.about ? ` about ${w.about}` : ''}`;
    case 'every': {
      const each = w.unit === 'hour' ? 'every hour'
        : w.unit === 'day' ? (w.days ? `every ${and(w.days.map((d) => NAMES[d]))}` : 'every day')
        : w.unit === 'week' ? `every ${and((w.days ?? ['mon']).map((d) => NAMES[d]))}`
        : w.unit === 'month' ? `every month on day ${w.day ?? 1}`
        : `every year on ${new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(new Date(Date.UTC(2028, (w.month ?? 1) - 1, w.day ?? 1)))}`;
      return `${each}${w.unit === 'hour' ? '' : ` at ${at}`}${w.until ? ` until ${sayDay(w.until)}` : ''}`;
    }
  }
}
