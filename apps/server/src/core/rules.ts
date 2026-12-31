import { z } from 'zod';
import type { Action } from '@pah/core';
import { run } from '../db/index.ts';
import { ApiError } from './errors.ts';
import { getUser } from './users.ts';

/**
 * The user's own rules. Limits and contacts are checked by code on every action, whoever asks; other "never" rules are
 * instructions the worker follows. AI can only ever make a rule stricter: loosening one needs the user's phone code.
 */
export const Rules = z.object({
  /** The most one order may cost. Orders in another currency are refused. */
  spend_limit: z.object({ cents: z.number().int().min(0).max(100_000_000), currency: z.string().regex(/^[A-Z]{3}$/) }).default({ cents: 200_000, currency: 'INR' }),
  /** Whether jobs that run on their own may read the user's email. Asking for it in a task is always fine. */
  read_email: z.boolean().default(false),
  never: z.array(z.string().min(3).max(200)).max(20).default([]),
});
export type Rules = z.infer<typeof Rules>;

export const rulesOf = (u: { rules_json: string }): Rules => Rules.parse(JSON.parse(u.rules_json || '{}'));
export function saveRules(userId: string, change: Partial<Rules>): Rules {
  const next = Rules.parse({ ...rulesOf(getUser(userId)!), ...change });
  run('UPDATE users SET rules_json = ? WHERE id = ?', JSON.stringify(next), userId);
  return next;
}

/** Whether a change gives Agent-O-Phone more freedom, which needs a code from the user's phone. */
export function loosens(now: Rules, next: Rules): boolean {
  return next.spend_limit.cents > now.spend_limit.cents || next.spend_limit.currency !== now.spend_limit.currency
    || (next.read_email && !now.read_email) || now.never.some((n) => !next.never.includes(n));
}

export function addNever(userId: string, text: string): Rules {
  const { never } = rulesOf(getUser(userId)!);
  const rule = text.trim().replace(/\s+/g, ' ').slice(0, 200);
  return rule.length < 3 || never.some((n) => n.toLowerCase() === rule.toLowerCase()) ? rulesOf(getUser(userId)!) : saveRules(userId, { never: [...never, rule].slice(-20) });
}

export const money = (cents: number, currency: string) => {
  try { return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', { style: 'currency', currency, minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100); } catch { return `${(cents / 100).toFixed(2)} ${currency}`; }
};

/** Addresses, websites and phone numbers named in "never" rules: "never email boss@acme.com", "nothing to acme.com". */
const CONTACT = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b|\+?\d[\d ()-]{6,}\d/gi;
const digits = (s: string) => s.replace(/\D/g, '');

/** Refuses an action the user's rules don't allow, before anyone is asked about it. */
export function checkRules(rules: Rules, action: Action) {
  const text = JSON.stringify(action.payload).toLowerCase();
  for (const n of rules.never) {
    for (const c of n.toLowerCase().match(CONTACT) ?? []) {
      const hit = /^[+\d]/.test(c) && digits(c).length >= 7 && !/[a-z]/.test(c) ? digits(text).includes(digits(c)) : text.includes(c);
      if (hit) throw new ApiError(403, 'your_rules', `your rule "${n}" doesn't allow this`);
    }
  }
  if (action.type === 'order') {
    const { total_cents, currency } = action.payload, l = rules.spend_limit;
    if (currency !== l.currency) throw new ApiError(403, 'your_rules', `this order is in ${currency}, and your spending limit is in ${l.currency}`);
    if (total_cents > l.cents) throw new ApiError(403, 'your_rules', `it costs ${money(total_cents, currency)}, more than your limit of ${money(l.cents, l.currency)} per order`);
  }
}
