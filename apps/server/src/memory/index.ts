/**
 * What Agent-O-Phone knows about the user's daily life, in one shape for everything: things at home, bills, subscriptions,
 * purchases, people, dates, documents, parcels. A new kind of job needs no new table.
 *
 * AI only says what happened ("bought milk, 60 rupees"). Every date, average and total is worked out here.
 */
import { z } from 'zod';
import { all, newId, now, one, run, tx } from '../db/index.ts';
import { addDays, addMonths, daysBetween, isDay, sayDay, today, zoneOf } from '../core/clock.ts';
import { ApiError } from '../core/errors.ts';
import { money } from '../core/rules.ts';
import { getUser } from '../core/users.ts';

export const KINDS = ['item', 'bill', 'subscription', 'purchase', 'person', 'date', 'document', 'parcel', 'place', 'fact'] as const;
export type Kind = (typeof KINDS)[number];
const EVENTS = ['bought', 'ran_out', 'paid', 'arrived', 'cancelled', 'done'] as const;
const REPEATS = ['week', 'month', 'quarter', 'year'] as const;
/** What a "date" means for each kind, so "due" is never said about a birthday. */
const DUE_WORD: Record<Kind, string> = { item: 'needed', bill: 'due', subscription: 'renews', purchase: 'warranty ends', person: 'birthday', date: 'on', document: 'expires', parcel: 'arrives', place: 'on', fact: 'on' };

const day = z.string().refine(isDay, 'a date like 2026-12-31');
const text = z.string().min(1).max(120);
export const Note = z.object({
  kind: z.enum(KINDS),
  name: text,
  amount: z.number().nonnegative().max(1e8).nullish(),
  currency: z.string().regex(/^[A-Za-z]{3}$/).nullish(),
  date: day.nullish(),
  repeats: z.enum(REPEATS).nullish(),
  on_shopping_list: z.boolean().nullish(),
  details: z.record(z.string().max(40), z.union([z.string().max(400), z.number(), z.boolean()])).nullish(),
  happened: z.enum(EVENTS).nullish(),
  quantity: z.number().positive().max(1e6).nullish(),
  on: day.nullish(),
});
export type Note = z.infer<typeof Note>;

export interface RecordRow {
  id: string; user_id: string; kind: Kind; name: string; key: string; amount_cents: number | null; currency: string | null; due_on: string | null;
  repeats: (typeof REPEATS)[number] | null; on_list: number; details_json: string; source: string; status: 'active' | 'done'; created_at: string; updated_at: string;
}
interface EventRow { what: (typeof EVENTS)[number]; on_day: string; amount_cents: number | null; currency: string | null; qty: number | null }

const keyOf = (name: string) => name.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const getRecord = (userId: string, id: string) => one<RecordRow>('SELECT * FROM records WHERE id = ? AND user_id = ?', id, userId);
const eventsOf = (id: string) => all<EventRow>('SELECT what, on_day, amount_cents, currency, qty FROM record_events WHERE record_id = ? ORDER BY on_day, id', id);

/** Card numbers, passwords and identity numbers are never kept, whoever asks. */
export function secretIn(value: unknown): string | null {
  const s = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  for (const m of s.match(/\d(?:[ -]?\d){12,18}/g) ?? []) {
    const d = m.replace(/\D/g, '');
    let sum = 0;
    for (let i = 0; i < d.length; i++) { let n = Number(d[d.length - 1 - i]); if (i % 2) { n *= 2; if (n > 9) n -= 9; } sum += n; }
    if (sum % 10 === 0) return 'a card number';
  }
  if (/\b(pass(word|code)|cvv|cvc|otp|pin( code| number)?)\b[^a-z0-9]{0,6}(is )?[^\s"]*\d/i.test(s) || /\bpassword\b"?\s*[:=]\s*"?\S/i.test(s)) return 'a password or PIN';
  if (/\b[A-Z]{5}\d{4}[A-Z]\b/.test(s) || /\b(aadha+r|ssn|social security|passport (no|number))\b[^a-z0-9]{0,6}(is |no\.? |number )?[a-z]?\d{4,}/i.test(s)) return 'an identity number';
  return null;
}

const next = (d: string, repeats: RecordRow['repeats'], keepDay: number) => (repeats === 'week' ? addDays(d, 7) : addMonths(d, repeats === 'month' ? 1 : repeats === 'quarter' ? 3 : 12, keepDay));
const dayKept = (r: Pick<RecordRow, 'details_json' | 'due_on'>) => Number((JSON.parse(r.details_json) as { _day?: number })._day ?? r.due_on?.slice(8) ?? 1);

/** Birthdays and yearly dates come round by themselves; a bill moves on only when it's paid. */
function comingUp(r: RecordRow, now: string): string | null {
  if (!r.due_on || !r.repeats || r.kind === 'bill') return r.due_on;
  let d = r.due_on;
  for (let i = 0; d < now && i < 2000; i++) d = next(d, r.repeats, dayKept(r));
  return d;
}

/** Saves what the user said, or what happened. The same thing is updated, not added twice. */
export function remember(userId: string, notes: Note[], source = 'you'): RecordRow[] {
  const zone = zoneOf(getUser(userId)!), day0 = today(zone);
  const limit = rulesCurrency(userId);
  return tx(() => notes.map((n) => {
    const secret = secretIn({ name: n.name, ...n.details });
    if (secret) throw new ApiError(422, 'secret', `"${n.name.replace(/\d/g, '•')}" contains ${secret}, and those are never saved`);
    const key = keyOf(n.name) || n.name.toLowerCase();
    const old = one<RecordRow>('SELECT * FROM records WHERE user_id = ? AND kind = ? AND key = ?', userId, n.kind, key);
    const cents = n.amount == null ? null : Math.round(n.amount * 100);
    const currency = cents === null ? old?.currency ?? null : (n.currency ?? old?.currency ?? limit).toUpperCase();
    const id = old?.id ?? newId('rec');
    // Birthdays and yearly dates repeat even if nobody said so.
    const repeats = n.repeats ?? old?.repeats ?? (n.kind === 'person' && n.date ? 'year' : null);
    let due = n.date ?? old?.due_on ?? null;
    const details = { ...(old ? JSON.parse(old.details_json) as object : {}), ...n.details, ...(n.date ? { _day: Number(n.date.slice(8)) } : {}) } as { _day?: number };
    // Paying a repeating bill moves it to the next time.
    if (n.happened === 'paid' && !n.date && due && repeats) { const keep = details._day ?? Number(due.slice(8)); const paid = n.on ?? day0; do due = next(due, repeats, keep); while (due <= paid); }
    const onList = n.on_shopping_list ?? (n.happened === 'bought' ? false : n.happened === 'ran_out' ? true : !!old?.on_list);
    const over = ['cancelled', 'done'].includes(n.happened ?? '') || (n.happened === 'arrived' && n.kind === 'parcel') || (n.happened === 'paid' && !repeats);
    const status = over ? 'done' : 'active';
    if (old) run('UPDATE records SET name = ?, amount_cents = ?, currency = ?, due_on = ?, repeats = ?, on_list = ?, details_json = ?, status = ?, updated_at = ? WHERE id = ?', n.name.trim(), cents ?? old.amount_cents, currency, due, repeats, onList ? 1 : 0, JSON.stringify(details), status, now(), id);
    else run('INSERT INTO records (id, user_id, kind, name, key, amount_cents, currency, due_on, repeats, on_list, details_json, source, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', id, userId, n.kind, n.name.trim(), key, cents, currency, due, repeats, onList ? 1 : 0, JSON.stringify(details), source, status);
    if (n.happened) run('INSERT INTO record_events (record_id, user_id, what, on_day, amount_cents, currency, qty) VALUES (?,?,?,?,?,?,?)', id, userId, n.happened, n.on ?? day0, cents ?? (n.happened === 'paid' ? old?.amount_cents ?? null : null), currency, n.quantity ?? null);
    return getRecord(userId, id)!;
  }));
}
const rulesCurrency = (userId: string) => { try { return (JSON.parse(getUser(userId)!.rules_json) as { spend_limit?: { currency?: string } }).spend_limit?.currency ?? 'INR'; } catch { return 'INR'; } };

/** Corrects or removes something from the dashboard. */
export function editRecord(userId: string, id: string, c: { name?: string; amount?: number | null; date?: string | null; on_shopping_list?: boolean }) {
  const r = getRecord(userId, id);
  if (!r) throw new ApiError(404, 'not_found', 'That no longer exists.');
  if (c.date && !isDay(c.date)) throw new ApiError(422, 'bad_date', 'Pick a valid date.');
  if (c.amount != null && !(c.amount >= 0 && c.amount <= 1e8)) throw new ApiError(422, 'bad_amount', 'The amount must be a number.');
  const name = c.name?.trim().slice(0, 120) || r.name;
  if (secretIn(name)) throw new ApiError(422, 'secret', 'Card numbers, passwords and identity numbers are never saved.');
  const key = keyOf(name) || name.toLowerCase();
  if (one('SELECT 1 FROM records WHERE user_id = ? AND kind = ? AND key = ? AND id != ?', userId, r.kind, key, id)) throw new ApiError(409, 'exists', `Agent-O-Phone already knows "${name}".`);
  const details = c.date ? { ...JSON.parse(r.details_json) as object, _day: Number(c.date.slice(8)) } : JSON.parse(r.details_json) as object;
  run('UPDATE records SET name = ?, key = ?, amount_cents = ?, currency = COALESCE(currency, ?), due_on = ?, on_list = ?, details_json = ?, updated_at = ? WHERE id = ?',
    name, key, c.amount === undefined ? r.amount_cents : c.amount === null ? null : Math.round(c.amount * 100), rulesCurrency(userId), c.date === undefined ? r.due_on : c.date, c.on_shopping_list === undefined ? r.on_list : c.on_shopping_list ? 1 : 0, JSON.stringify(details), now(), id);
  return getRecord(userId, id)!;
}
export const forget = (userId: string, id: string) => run('DELETE FROM records WHERE id = ? AND user_id = ?', id, userId).changes === 1;

/* ── What it means today ────────────────────────────────── */

const median = (l: number[]) => { const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
export interface Known { id: string; kind: Kind; name: string; amount: string | null; date: string | null; days: number | null; low: boolean; on_list: boolean; facts: string[]; details: Record<string, unknown>; status: string }

/** One record with everything worked out: how many days are left, what it usually costs, whether it's running low. */
export function known(r: RecordRow, day0: string): Known {
  const events = eventsOf(r.id), facts: string[] = [];
  const due = r.status === 'active' ? comingUp(r, day0) : r.due_on;
  const days = due ? daysBetween(day0, due) : null;
  if (due && r.status === 'active') facts.push(`${DUE_WORD[r.kind]} ${days === 0 ? 'today' : days === 1 ? 'tomorrow' : days! > 1 ? `in ${days} days` : `${-days!} ${days === -1 ? 'day' : 'days'} ago`} (${sayDay(due)})`);
  const bought = [...new Set(events.filter((e) => e.what === 'bought').map((e) => e.on_day))];
  let low = !!r.on_list;
  if (bought.length) facts.push(`last bought ${daysAgo(daysBetween(bought.at(-1)!, day0))}`);
  if (bought.length >= 3) {
    // Three purchases give two gaps: enough to say "usually".
    const gap = Math.max(1, Math.round(median(bought.slice(1).map((d, i) => daysBetween(bought[i]!, d)))));
    const left = gap - daysBetween(bought.at(-1)!, day0);
    facts.push(`usually bought every ${gap} days`);
    if (left <= 2 && !r.on_list) { low = true; facts.push('probably running low'); }
  }
  const paid = events.filter((e) => ['paid', 'bought'].includes(e.what) && e.amount_cents != null && e.currency === r.currency);
  if (paid.length >= 2) {
    const [a, b] = [paid.at(-2)!.amount_cents!, paid.at(-1)!.amount_cents!], change = a ? Math.round(((b - a) / a) * 100) : 0;
    if (Math.abs(change) >= 5) facts.push(`last time ${money(b, r.currency!)}, ${Math.abs(change)}% ${change > 0 ? 'more' : 'less'} than the time before`);
  }
  const { _day, ...details } = JSON.parse(r.details_json) as Record<string, unknown>;
  void _day;
  return { id: r.id, kind: r.kind, name: r.name, amount: r.amount_cents == null || !r.currency ? null : `${money(r.amount_cents, r.currency)}${r.repeats && r.kind !== 'person' ? ` every ${r.repeats}` : ''}`, date: due, days, low, on_list: !!r.on_list, facts, details, status: r.status };
}
const daysAgo = (n: number) => (n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`);

export interface Query { kinds?: string[]; search?: string; within_days?: number; running_low?: boolean; shopping_list?: boolean; include_done?: boolean; limit?: number }
export function recall(userId: string, q: Query = {}): Known[] {
  const day0 = today(zoneOf(getUser(userId)!));
  const words = keyOf(q.search ?? '').split(' ').filter((w) => w.length > 1);
  return all<RecordRow>(`SELECT * FROM records WHERE user_id = ? ${q.include_done ? '' : "AND status = 'active'"} ORDER BY due_on IS NULL, due_on, updated_at DESC LIMIT 1000`, userId)
    .filter((r) => !q.kinds?.length || q.kinds.includes(r.kind))
    .filter((r) => !words.length || words.some((w) => `${r.key} ${r.details_json.toLowerCase()}`.includes(w)))
    .map((r) => known(r, day0))
    .filter((k) => q.within_days === undefined || (k.days !== null && k.days <= q.within_days))
    .filter((k) => !q.running_low || k.low)
    .filter((k) => !q.shopping_list || k.on_list)
    .slice(0, q.limit ?? 60);
}

/** Money spent, added up per currency. A month that isn't over is compared with the same days of the month before. */
export function spending(userId: string, month?: string) {
  const day0 = today(zoneOf(getUser(userId)!));
  const m = /^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? '') ? month! : day0.slice(0, 7);
  const upTo = m === day0.slice(0, 7) ? day0.slice(8) : '31', prev = addMonths(`${m}-01`, -1).slice(0, 7);
  const sums = (of: string) => all<{ kind: string; currency: string; cents: number }>(
    `SELECT r.kind, e.currency, SUM(e.amount_cents) cents FROM record_events e JOIN records r ON r.id = e.record_id
     WHERE e.user_id = ? AND e.what IN ('bought','paid') AND e.amount_cents IS NOT NULL AND e.on_day BETWEEN ? AND ? GROUP BY r.kind, e.currency`, userId, `${of}-01`, `${of}-${upTo}`);
  const here = sums(m), before = sums(prev);
  return [...new Set([...here, ...before].map((x) => x.currency))].map((currency) => {
    const add = (l: typeof here) => l.filter((x) => x.currency === currency).reduce((n, x) => n + x.cents, 0);
    const total = add(here), last = add(before);
    return {
      month: m, total: money(total, currency), same_days_last_month: money(last, currency), change: last ? `${Math.abs(Math.round(((total - last) / last) * 100))}% ${total >= last ? 'more' : 'less'}` : null,
      by_kind: Object.fromEntries(here.filter((x) => x.currency === currency).map((x) => [x.kind, money(x.cents, currency)])),
    };
  });
}

/** 'Electricity: ₹1,240, due in 3 days (Sat 26 Dec 2026)' */
export const line = (k: Known) => `${k.name}${k.kind === 'person' ? "'s" : ':'}${k.amount ? ` ${k.amount},` : ''} ${k.facts[0] ?? ''}`.replace(/[ ,:]+$/, '');
/** What a job that runs before a date should mention: everything due by then, and not long past. */
export function dueSoon(userId: string, days: number, kinds?: string[], names?: string[]) {
  const only = names?.map(keyOf);
  return recall(userId, { within_days: days, kinds: only?.length ? undefined : kinds, limit: 1000 }).filter((k) => k.days! >= -3 && k.kind !== 'item' && (!only?.length || only.includes(keyOf(k.name))));
}
