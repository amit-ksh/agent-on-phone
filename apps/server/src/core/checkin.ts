import { z } from 'zod';
import type { CheckInPayload } from '@pah/core';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { secretIn } from '../memory/index.ts';
import { aboutPhone } from '../signup/person.ts';
import { addDays, clock, localTime, sayWhen, today, type When } from './clock.ts';
import { LANGUAGES, langOf } from './language.ts';
import { numberProblem } from './numbers.ts';
import { validTimeZone } from './quiet.ts';
import type { User } from './users.ts';

/**
 * Regular calls to someone the user cares about ("call Mum every day at 9 and ask if she took her medicine").
 *
 * This is the one thing in Agent-O-Phone where a single yes covers many actions, so what it covers is kept small and exact: one
 * person, up to three times a day, the exact words, and never longer than 30 days. Everything here is checked when it is
 * planned, when it is changed, when it is approved and again before each call (goals/checkins.ts).
 */
export type CheckIn = CheckInPayload;
export const DAYS_PER_YES = 30;
/** Nobody is phoned for someone else earlier or later than this, on their own clock. */
const EARLIEST = '07:00', LATEST = '21:00';
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

/** What a job keeps about its calls. The approval `approved` holds what may really be said, and when. */
export const CheckInPlan = z.object({
  name: z.string().min(1).max(60), say: z.array(z.string().min(2).max(200)).min(1).max(5), language: z.string(),
  to: z.string().optional(), city: z.string().max(80).optional(), zone: z.string().optional(),
  /** The user gave the times on their own clock. */
  mine: z.boolean().optional(),
  /** The user said when it ends, so Agent-O-Phone doesn't offer to go on. */
  ends: z.boolean().optional(),
  approved: z.string().optional(),
  /** The version that waits for a yes. */
  asked: z.string().optional(),
  /** Number and times, to notice when the same calls are asked for twice. */
  slot: z.string().optional(),
  /** When the person called pressed 1. Without it only that question is asked. */
  agreed_at: z.string().optional(),
  /** Times they picked up and didn't press 1. */
  unsure: z.number().int().optional(),
});
export type CheckInPlan = z.infer<typeof CheckInPlan>;

export const scheduleOf = (p: Pick<CheckIn, 'at' | 'days' | 'until'>): When => ({ type: 'every', unit: 'day', at: p.at, ...(p.days ? { days: p.days } : {}), until: p.until });
const longDay = (day: string) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(new Date(`${day}T00:00:00Z`));
/** "every day at 9:00 AM, London time" */
export const sayTimes = (p: Pick<CheckIn, 'at' | 'days' | 'zone_name'>) => `${sayWhen({ type: 'every', unit: 'day', at: p.at, ...(p.days ? { days: p.days } : {}) }, 'UTC')}${p.zone_name ? `, ${p.zone_name}` : ''}`;
export const sayUntil = (p: Pick<CheckIn, 'until'>) => `until ${longDay(p.until)}`;
/** "phone Mum at +44…, every day at 9:00 AM, London time, until 25 January, in Hindi" */
export const describeCheckIn = (p: CheckIn) => `phone ${p.name} at ${p.to}, ${sayTimes(p)}, ${sayUntil(p)}${langOf(p.language) === 'en' ? '' : `, in ${LANGUAGES[langOf(p.language)]!.name}`}`;
/** The words, as they are read to the user before they decide. */
export const wordsOf = (p: Pick<CheckIn, 'say'>) => p.say.map((s) => (/[.!?…।]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)).join(' ');

/** Whether two time zones show the same time all year, whatever they are called ("Asia/Calcutta", "Asia/Kolkata"). */
export const sameClock = (a: string, b: string) => [0, 91, 182, 273].every((d) => { const at = new Date(Date.now() + d * 86_400_000); return JSON.stringify(localTime(a, at)) === JSON.stringify(localTime(b, at)); });
export const zoneLabel = (zone: string, own: string) => (sameClock(zone, own) ? undefined : `${zone.split('/').at(-1)!.replace(/_/g, ' ')} time`);

/** A phone number as someone writes or says it, with or without the country code. */
export function readPhone(said: string, user: Pick<User, 'phone'>): string | undefined {
  const own = user.phone ? parsePhoneNumberFromString(user.phone)?.country : undefined;
  for (const part of [...(said.match(/\+?\d[\d ().-]{5,20}\d/g) ?? []), said]) {
    const p = parsePhoneNumberFromString(part, own);
    if (p?.isValid()) return p.number;
  }
  return undefined;
}

/** Why Agent-O-Phone won't make these calls, in words for the user, or null if it may. */
export function checkInProblem(user: Pick<User, 'phone'>, p: CheckIn): string | null {
  const refused = numberProblem(p.to);
  if (refused) return refused;
  if (!aboutPhone(p.to).ok) return "that isn't a phone number I can call";
  if (p.to === user.phone) return "that is your own number; I can call you myself if you ask me to remind you by phone";
  if (!validTimeZone(p.zone)) return "I don't know their time zone";
  if (p.at.some((t) => minutes(t) < minutes(EARLIEST) || minutes(t) > minutes(LATEST))) return `I only phone other people between ${clock(EARLIEST)} and ${clock(LATEST)} on their clock`;
  const at = p.at.map(minutes).sort((a, b) => a - b);
  if (at.some((t, i) => i > 0 && t - at[i - 1]! < 60)) return 'the times are less than an hour apart';
  const now = today(p.zone);
  if (p.until < now) return 'the last day is already over';
  if (p.until > addDays(now, DAYS_PER_YES)) return `one yes can't last longer than ${DAYS_PER_YES} days`;
  if (!LANGUAGES[langOf(p.language)]?.call) return "I can't speak that language on calls yet";
  const secret = p.say.map(secretIn).find(Boolean);
  if (secret) return `I never say ${secret} on a call`;
  return null;
}

/** Whether a yes from the person called still counts: the same number, times and words. A longer end is fine. */
export const sameCalls = (a: CheckIn | undefined, b: CheckIn) => !!a && a.to === b.to && a.language === b.language && JSON.stringify([a.at, a.days, a.zone, a.say]) === JSON.stringify([b.at, b.days, b.zone, b.say]);
