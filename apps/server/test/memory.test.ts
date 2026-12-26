import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.OWNER_PHONE_NUMBER = '+919800000001';
const { ensureOwner, getUser, OWNER_ID } = await import('../src/core/users.ts');
const { run } = await import('../src/db/index.ts');
const { addDays, addMonths, comingDays, localTime, nextTime, onSaidDay, sayWhen, today, toUtc, When, zoneOf } = await import('../src/core/clock.ts');
const { dueSoon, editRecord, forget, line, recall, remember, secretIn, spending } = await import('../src/memory/index.ts');
const { addNever, checkRules, loosens, Rules, rulesOf, saveRules } = await import('../src/core/rules.ts');

ensureOwner();
const IST = 'Asia/Kolkata', day0 = today(IST);
beforeEach(() => { run('DELETE FROM records'); run("UPDATE users SET rules_json = '{}'"); });
const next = (w: unknown, zone: string, at: string) => nextTime(When.parse(w), zone, new Date(at));

test('times are worked out on the user\'s own clock, also across daylight saving', () => {
  assert.equal(zoneOf(getUser(OWNER_ID)!), IST, 'from the phone\'s country until they set one');
  assert.equal(next({ type: 'every', unit: 'day', at: '21:00' }, IST, '2026-12-23T12:00:00Z'), '2026-12-23T15:30:00.000Z');
  assert.equal(next({ type: 'every', unit: 'day', at: ['08:00', '20:00'] }, IST, '2026-12-23T12:00:00Z'), '2026-12-23T14:30:00.000Z');
  assert.equal(next({ type: 'every', unit: 'week', days: ['mon'], at: '09:00' }, IST, '2026-12-23T12:00:00Z'), '2026-12-28T03:30:00.000Z');
  assert.equal(next({ type: 'every', unit: 'month', day: 31, at: '09:00' }, 'UTC', '2027-02-01T00:00:00Z'), '2027-02-28T09:00:00.000Z');
  assert.equal(next({ type: 'every', unit: 'year', month: 2, day: 29, at: '09:00' }, 'UTC', '2026-12-23T00:00:00Z'), '2027-02-28T09:00:00.000Z');
  assert.equal(next({ type: 'every', unit: 'day', at: '09:00', until: '2026-12-24' }, 'UTC', '2026-12-24T10:00:00Z'), null);
  assert.equal(next({ type: 'once', at: '2026-12-23T18:00' }, IST, '2026-12-23T12:00:00Z'), '2026-12-23T12:30:00.000Z');
  assert.equal(next({ type: 'once', at: '2026-12-23T17:00' }, IST, '2026-12-23T12:00:00Z'), null, 'already past');
  // London: 09:00 is 09:00 UTC in winter and 08:00 UTC in summer.
  assert.equal(toUtc('2027-03-27', '09:00', 'Europe/London'), '2027-03-27T09:00:00.000Z');
  assert.equal(toUtc('2027-03-28', '09:00', 'Europe/London'), '2027-03-28T08:00:00.000Z');
  assert.equal(localTime(IST, new Date('2026-12-23T19:00:00Z')).day, '2026-12-24');
  assert.equal(When.safeParse({ type: 'every', unit: 'day', at: '25:00' }).success, false);
  assert.equal(When.safeParse({ type: 'email' }).success, false);
});

test('"on Friday" is a Friday, even when AI counted wrong', () => {
  const sat = new Date('2026-12-26T14:00:00Z');
  assert.match(comingDays(IST, sat), /^sun 2026-12-27, mon 2026-12-28, .*fri 2027-01-01, sat 2027-01-02 \(a weekday said alone.*\); the week after that: sun 2027-01-03, .*sat 2027-01-09$/);
  const day = (said: string, at: string) => (onSaidDay({ type: 'once', at }, said, IST, sat) as { at: string }).at;
  assert.equal(day('Remind me on Friday at 10 am to renew my passport', '2026-12-31T10:00'), '2027-01-01T10:00');
  assert.equal(day('remind me on friday', '2027-01-01T10:00'), '2027-01-01T10:00', 'right stays right');
  assert.equal(day('remind me on Saturday at 9', '2026-12-27T09:00'), '2027-01-02T09:00', 'never in the past');
  assert.equal(day('remind me the day before the Friday meeting', '2026-12-31T10:00'), '2026-12-31T10:00');
  assert.equal(day('remind me on Monday about the meeting on Friday', '2026-12-28T10:00'), '2026-12-28T10:00', 'two days: left alone');
});

test('the schedule is said in plain words', () => {
  const at = new Date('2026-12-23T12:00:00Z');
  const say = (w: unknown) => sayWhen(When.parse(w), IST, at);
  assert.equal(say({ type: 'once', at: '2026-12-24T18:00' }), 'tomorrow at 6:00 PM');
  assert.equal(say({ type: 'every', unit: 'week', days: ['mon', 'thu'], at: '09:00' }), 'every Monday and Thursday at 9:00 AM');
  assert.equal(say({ type: 'every', unit: 'month', day: 1, at: '00:15' }), 'every month on day 1 at 12:15 AM');
  assert.equal(say({ type: 'before', days: 3, at: '09:00' }), '3 days before, at 9:00 AM');
  assert.equal(say({ type: 'email', from: 'hdfc', about: 'statement' }), 'when an email arrives from hdfc about statement');
});

test('groceries: what ran out is on the list, buying takes it off, and habits show what runs low', () => {
  remember(OWNER_ID, [{ kind: 'item', name: 'Milk', happened: 'ran_out' }, { kind: 'item', name: 'eggs', on_shopping_list: true }]);
  assert.deepEqual(recall(OWNER_ID, { shopping_list: true }).map((k) => k.name).sort(), ['Milk', 'eggs']);
  remember(OWNER_ID, [{ kind: 'item', name: 'milk', happened: 'bought', amount: 60, quantity: 2 }]);
  assert.deepEqual(recall(OWNER_ID, { shopping_list: true }).map((k) => k.name), ['eggs'], 'one milk, not two');
});

test('running low needs three purchases and a real gap', () => {
  for (const n of [40, 20]) remember(OWNER_ID, [{ kind: 'item', name: 'rice', happened: 'bought', on: addDays(day0, -n) }]);
  assert.equal(recall(OWNER_ID)[0]!.low, false);
  run('DELETE FROM records');
  for (const n of [59, 39, 19]) remember(OWNER_ID, [{ kind: 'item', name: 'rice', happened: 'bought', on: addDays(day0, -n) }]);
  const rice = recall(OWNER_ID, { running_low: true })[0]!;
  assert.match(rice.facts.join(), /last bought 19 days ago.*usually bought every 20 days.*running low/);
});

test('a paid bill moves to its next date and shows how the price changed; a one-off is done', () => {
  const due = addDays(day0, 2);
  remember(OWNER_ID, [{ kind: 'bill', name: 'Electricity', amount: 1000, date: due, repeats: 'month' }]);
  assert.equal(line(recall(OWNER_ID)[0]!).startsWith('Electricity: ₹1,000 every month, due in 2 days'), true);
  remember(OWNER_ID, [{ kind: 'bill', name: 'electricity', happened: 'paid' }]);
  assert.equal(recall(OWNER_ID)[0]!.date, addMonths(due, 1));
  remember(OWNER_ID, [{ kind: 'bill', name: 'electricity', happened: 'paid', amount: 1300 }]);
  assert.match(recall(OWNER_ID)[0]!.facts.join(), /last time ₹1,300, 30% more/);
  remember(OWNER_ID, [{ kind: 'bill', name: 'Plumber', amount: 500, date: day0 }]);
  remember(OWNER_ID, [{ kind: 'bill', name: 'plumber', happened: 'paid' }]);
  assert.equal(recall(OWNER_ID, { search: 'plumber' }).length, 0);
  assert.equal(spending(OWNER_ID)[0]!.total, '₹2,800');
});

test('month ends and birthdays come round correctly', () => {
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(addMonths('2027-02-28', 1, 31), '2027-03-31', 'the 31st is remembered');
  const last = addMonths(addDays(day0, 1), -12 * 30);
  remember(OWNER_ID, [{ kind: 'person', name: 'Mom', date: last }]);
  assert.deepEqual(dueSoon(OWNER_ID, 3).map((k) => [k.name, k.days]), [['Mom', 1]]);
  assert.match(line(dueSoon(OWNER_ID, 3)[0]!), /^Mom's birthday tomorrow/);
});

test('secrets are never kept, and things can be corrected or forgotten', () => {
  assert.equal(secretIn('4111 1111 1111 1111'), 'a card number');
  assert.equal(secretIn('wifi password: hunter22'), 'a password or PIN');
  assert.equal(secretIn('Aadhaar number 2345 6789 0123'.replace(/ (?=\d{4} \d)/, ' ')), 'an identity number');
  for (const ok of ['Consumer no 123456789012', 'Order 2026-12-23 for 1240', 'Pin board from Ikea', 'passport']) assert.equal(secretIn(ok), null, ok);
  assert.throws(() => remember(OWNER_ID, [{ kind: 'fact', name: 'card', details: { number: '4111111111111111' } }]), /never saved/);
  const [r] = remember(OWNER_ID, [{ kind: 'bill', name: 'Rent', amount: 100 }]);
  assert.equal(editRecord(OWNER_ID, r!.id, { amount: 200, name: 'House rent', date: '2027-01-01' }).amount_cents, 20000);
  assert.throws(() => editRecord(OWNER_ID, r!.id, { date: '2027-02-31' }), /valid date/);
  assert.equal(forget('someone_else', r!.id), false);
  assert.equal(forget(OWNER_ID, r!.id), true);
  assert.equal(recall(OWNER_ID).length, 0);
});

test('rules: contacts and limits are enforced by code, and only stricter rules are free', () => {
  addNever(OWNER_ID, 'Never email boss@acme.example'); addNever(OWNER_ID, 'never call +1 555 000 1234'); addNever(OWNER_ID, 'never email boss@acme.example');
  const rules = rulesOf(getUser(OWNER_ID)!);
  assert.equal(rules.never.length, 2);
  const mail = (to: string) => ({ type: 'send_email' as const, payload: { to: [to], subject: 'x', body: 'y' } });
  assert.throws(() => checkRules(rules, mail('Boss@acme.example')), /your rule/);
  assert.doesNotThrow(() => checkRules(rules, mail('sam@acme.example')));
  assert.throws(() => checkRules(rules, { type: 'phone_call', payload: { to: '+15550001234', name: 'X', goal: 'ask something', may_share: [] } }), /your rule/);
  const base = Rules.parse({});
  assert.equal(base.spend_limit.cents, 200_000);
  assert.equal(loosens(base, { ...base, spend_limit: { cents: 100, currency: 'INR' } }), false);
  for (const more of [{ spend_limit: { cents: 200_001, currency: 'INR' } }, { spend_limit: { cents: 100, currency: 'USD' } }, { read_email: true }]) assert.equal(loosens(base, { ...base, ...more }), true);
  assert.equal(loosens(rules, { ...rules, never: [] }), true);
  saveRules(OWNER_ID, { never: [] });
});
