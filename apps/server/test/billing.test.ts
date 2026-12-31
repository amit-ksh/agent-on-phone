import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';
process.env.PADDLE_API_KEY = 'pdl_test';
process.env.PADDLE_CLIENT_TOKEN = 'test_token';
process.env.PADDLE_WEBHOOK_SECRET = 'whsec';
process.env.USER_DAILY_TASKS = '2';

const { ensureOwner } = await import('../src/core/users.ts');
const { all, now, one, run } = await import('../src/db/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { setPaddle, signedByPaddle } = await import('../src/billing/paddle.ts');
const { asksForPlan, isPro, subscriptionOf } = await import('../src/billing/plan.ts');
const { checkPayment, billingView, invoiceUrl, portalUrl, registerBillingJobs, sendPlanLink, startCheckout } = await import('../src/billing/index.ts');
const { callsLeft, checkApps, checkTasks } = await import('../src/core/limits.ts');
const { getCall, issueRelayPass, recordCall } = await import('../src/voice/calls.ts');
const { handleRelaySocket } = await import('../src/voice/relay.ts');
const { claimsPaid, saysACard } = await import('../src/voice/turns.ts');
const { heardOnWhatsApp } = await import('../src/orchestrator/index.ts');
const { createTask } = await import('../src/agent/tasks.ts');
const { recentChat } = await import('../src/core/chat.ts');
const { drainJobs } = await import('../src/jobs/queue.ts');
const { buildApp } = await import('../src/index.ts');

ensureOwner();
registerBillingJobs();
setAppsProvider({ configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }), connect: async () => ({ id: 'c', redirect_url: 'https://c.example' }), connections: async () => [], disconnect: async () => {} });
for (const [id, phone] of [['usr_ann', '+15550000002'], ['usr_ben', '+15550000003']]) run('INSERT INTO users (id, name, phone, phone_verified_at) VALUES (?,?,?,?)', id, id, phone, now());

/** A pretend Paddle. */
const TXN = 'txn_01hv8wptq8987qeep44cyrewp9', SUB = 'sub_01hv8x29kz0t586xy6zn1a62ny';
let txn: Record<string, any>, sub: Record<string, any>, made: object[] = [];
beforeEach(() => {
  for (const t of ['subscriptions', 'chat', 'jobs', 'tasks', 'calls']) run(`DELETE FROM ${t}`);
  run("DELETE FROM kv WHERE key LIKE 'checkout:%' OR key LIKE 'pay:%'");
  made = [];
  txn = { id: TXN, status: 'draft', subscription_id: null, customer_id: null, custom_data: { aop_user: 'usr_ann' }, billed_at: null, created_at: now(), currency_code: 'USD', details: { totals: { grand_total: '1200' } } };
  sub = { id: SUB, status: 'trialing', customer_id: 'ctm_1', custom_data: { aop_user: 'usr_ann' }, next_billed_at: '2027-01-10T00:00:00Z', scheduled_change: null };
  setPaddle({
    createTransaction: async (o) => { made.push(o); return { ...txn, custom_data: { aop_user: o.userId } } as never; }, transaction: async () => txn as never, subscription: async () => sub as never,
    payments: async () => [{ ...txn, status: 'completed', payments: [{ status: 'captured', method_details: { card: { type: 'visa', last4: '4242' } } }] }] as never, invoice: async () => 'https://invoice.example', portal: async () => 'https://portal.example', cancel: async () => {},
  });
});
const pay = () => { txn.status = 'completed'; txn.subscription_id = SUB; };

test('Pro starts only when Paddle says it was paid, for the person who paid', async () => {
  const c = await startCheckout('usr_ann');
  assert.equal((await startCheckout('usr_ann')).transaction_id, c.transaction_id);
  assert.equal(made.length, 1, 'opening it twice is one payment');
  assert.equal(await checkPayment('usr_ann', TXN), false);
  pay();
  await assert.rejects(checkPayment('usr_ben', TXN), /Unknown payment/);
  assert.ok(!isPro('usr_ben') && !isPro('usr_ann'));
  assert.equal(await checkPayment('usr_ann', TXN), true);
  await assert.rejects(startCheckout('usr_ann'), /already on Pro/);
  const v = await billingView('usr_ann');
  assert.deepEqual([v.plan, v.status, v.card, v.invoices[0]!.amount], ['pro', 'trialing', { brand: 'visa', last4: '4242' }, '$12.00']);
  assert.equal(all("SELECT 1 FROM audit_log WHERE event = 'plan.started' AND user_id = 'usr_ann'").length, 1);
});

test('a payment is noticed without the browser, and a second trial is never given', async () => {
  await startCheckout('usr_ann');
  assert.deepEqual(made, [{ userId: 'usr_ann', customerId: undefined, trial: true }]);
  pay();
  run("UPDATE jobs SET run_at = ? WHERE kind = 'billing.check'", now());
  await drainJobs(['billing.check']);
  assert.ok(isPro('usr_ann'));
  sub = { ...sub, status: 'canceled' };
  run("UPDATE subscriptions SET updated_at = '2020-01-01T00:00:00Z'");
  assert.equal((await billingView('usr_ann')).plan, 'free', 'an old answer is asked again');
  await startCheckout('usr_ann');
  assert.deepEqual(made[1], { userId: 'usr_ann', customerId: 'ctm_1', trial: false });
});

test('cancelling keeps Pro until the paid time is over', async () => {
  pay(); await checkPayment('usr_ann', TXN);
  sub = { ...sub, status: 'active', scheduled_change: { action: 'cancel', effective_at: '2027-02-10T00:00:00Z' } };
  run("UPDATE subscriptions SET updated_at = '2020-01-01T00:00:00Z'");
  const v = await billingView('usr_ann');
  assert.deepEqual([v.plan, v.renews_at, v.ends_at], ['pro', null, '2027-02-10T00:00:00Z']);
});

test("another product's subscription in the same Paddle account changes nothing", async () => {
  sub = { ...sub, custom_data: { accountId: 'someone' } };
  pay(); await checkPayment('usr_ann', TXN);
  assert.equal(all('SELECT 1 FROM subscriptions').length, 0);
});

test('asking for Pro is understood without AI, a question about something else is not taken for it', () => {
  for (const s of ['upgrade', 'I would like to upgrade and pay for the Pro plan', 'Can I get Pro?', "I'd like to upgrade to Agent-O-Phone Pro please", 'yes, upgrade me now', 'my plan']) assert.ok(asksForPlan(s), s);
  for (const s of ['upgrade my flight', 'pay for the gym', 'my plan is to leave at six', 'get protein powder', 'buy a pro camera']) assert.ok(!asksForPlan(s), s);
});

test('the plan sets how much one person can use', async () => {
  for (let i = 0; i < 2; i++) createTask({ userId: 'usr_ann', prompt: 'x', source: 'whatsapp' });
  assert.throws(() => checkTasks('usr_ann'), /2 things in one day.*UPGRADE/);
  assert.throws(() => checkApps('usr_ann', 'notion', ['gmail', 'slack', 'github']), /connects 3 apps/);
  assert.doesNotThrow(() => checkApps('usr_ann', 'gmail', ['gmail', 'slack', 'github']));
  // One Google account is one app to people, whatever parts of it Agent-O-Phone uses.
  assert.doesNotThrow(() => checkApps('usr_ann', 'googledrive', ['gmail', 'googlecalendar', 'slack', 'github']));
  assert.doesNotThrow(() => checkApps('usr_ann', 'notion', ['gmail', 'googlecalendar', 'googledrive', 'slack']));
  assert.throws(() => checkApps('usr_ann', 'gmail', ['notion', 'slack', 'github']), /All of Google counts as one/);
  for (let i = 0; i < 50; i++) recordCall({ direction: 'outbound', purpose: 'intake', userId: 'usr_ann' });
  run("UPDATE calls SET created_at = ?", new Date(Date.now() - 3 * 24 * 3600_000).toISOString());
  assert.equal(callsLeft('usr_ann'), false);
  assert.equal(callsLeft('usr_ben'), true);
  pay(); await checkPayment('usr_ann', TXN);
  assert.doesNotThrow(() => { checkTasks('usr_ann'); checkApps('usr_ann', 'notion', ['gmail', 'slack', 'github']); });
  assert.equal(callsLeft('usr_ann'), true);
});

test('invoices and the account page belong to the person who pays', async () => {
  await assert.rejects(portalUrl('usr_ben'), /don't have a paid plan/);
  pay(); await checkPayment('usr_ann', TXN);
  assert.equal(await invoiceUrl('usr_ann', TXN), 'https://invoice.example');
  await assert.rejects(invoiceUrl('usr_ben', TXN), /no longer exists/);
  txn.subscription_id = 'sub_other';
  await assert.rejects(invoiceUrl('usr_ann', TXN), /no longer exists/);
});

test('Paddle webhooks must be signed and fresh', async () => {
  const app = await buildApp();
  const body = JSON.stringify({ event_type: 'subscription.updated', data: { id: SUB, status: 'active', custom_data: { aop_user: 'usr_ben' } } });
  const sign = (ts: number, secret = 'whsec') => `ts=${ts};h1=${createHmac('sha256', secret).update(`${ts}:${body}`).digest('hex')}`;
  const t = Math.floor(Date.now() / 1000);
  const post = (sig: string) => app.inject({ method: 'POST', url: '/webhooks/paddle', headers: { 'content-type': 'application/json', 'paddle-signature': sig }, payload: body });
  for (const bad of ['', 'ts=1', sign(t, 'other'), sign(t - 3600)]) assert.equal((await post(bad)).statusCode, 401);
  assert.ok(!signedByPaddle(sign(t), body, ''), 'without a secret nothing is accepted');
  assert.equal((await post(sign(t))).statusCode, 204);
  await drainJobs(['billing.sync']);
  assert.ok(subscriptionOf('usr_ann') && !subscriptionOf('usr_ben'), 'what Paddle answers counts, not what the message says');
  await app.close();
});

test('the link sent to the phone opens the payment page, once it is theirs, and expires', async () => {
  const app = await buildApp();
  await sendPlanLink('usr_ann');
  assert.equal(all("SELECT 1 FROM kv WHERE key LIKE 'pay:%'").length, 1);
  assert.ok(!recentChat('usr_ann').some((s) => /pay\/[\w-]{20}/.test(s.text)), 'the link is not kept in the chat');
  assert.equal((await app.inject({ url: '/pay/guess' })).statusCode, 410);
  await app.close();
});

/* ── Paying during a call ── */

async function phone(direction: 'inbound' | 'outbound' = 'outbound') {
  const sent: string[] = [];
  const ws = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send(x: string) { const m = JSON.parse(x); sent.push(m.token ?? m.type); }, close() {} });
  handleRelaySocket(ws as never);
  const id = recordCall({ direction, purpose: 'intake', userId: 'usr_ann' });
  const send = async (m: object) => { ws.emit('message', JSON.stringify(m)); await new Promise((x) => setTimeout(x, 30)); return sent.at(-1) ?? ''; };
  await send({ type: 'setup', customParameters: { pass: issueRelayPass(id) } });
  return { id, sent, say: (voicePrompt: string) => send({ type: 'prompt', voicePrompt, last: true }), press: (digit: string) => send({ type: 'dtmf', digit }), hangUp: () => ws.emit('close') };
}

test('someone can pay during a call, and hears it once Paddle says so', async () => {
  heardOnWhatsApp('usr_ann');
  const c = await phone();
  assert.match(await c.say('Upgrade me to Pro'), /\$12 a month, and the first 14 days are free\. I've sent a payment link/);
  assert.equal(all("SELECT 1 FROM kv WHERE key LIKE 'pay:%'").length, 1);
  assert.match(await c.say("I've paid"), /link was opened/);
  await startCheckout('usr_ann'); // the link was opened
  const next = one<{ s: number }>("SELECT (julianday(run_at) - julianday('now')) * 86400 s FROM jobs WHERE kind = 'billing.check'")!.s;
  assert.ok(next < 4, `asked sooner while they wait: ${next} s`);
  assert.match(await c.say('It is done'), /can't see it yet/);
  assert.match(await c.say('okay'), /Take your time/);
  pay();
  run("UPDATE jobs SET run_at = ? WHERE kind = 'billing.check'", now());
  await drainJobs(['billing.check']);
  assert.match(c.sent.at(-1)!, /you're on Pro now, free for 14 days and then \$12 a month.*anything else/i);
  assert.match(await c.say('No thanks'), /^Okay\. Goodbye!$/);
  c.hangUp();
});

test('a card number is refused on a call, by voice and by key, and kept nowhere', async () => {
  const c = await phone();
  await c.say('upgrade');
  for (const said of ['4242 4242 4242 4242', 'four two four two', 'it expires 12 28', 'the CVV is one two three']) assert.match(await c.say(said), /don't tell me your card number.*payment page/, said);
  const before = c.sent.length;
  for (const d of '42424242') await c.press(d);
  assert.equal(c.sent.length, before + 1, 'said once, not for each key');
  const kept = getCall(c.id)!.transcript_json;
  assert.ok(!/4242|four two|12 28|pressed/.test(kept), kept);
  assert.match(kept, /a card number, not kept/);
  c.hangUp();
  const other = await phone();
  assert.match(await other.say('My card is 4242-4242-4242-4242'), /I never need it/);
  other.hangUp();
});

test('changing their mind ends the wait, and an incoming call says nothing about their plan', async () => {
  const c = await phone();
  await c.say('upgrade');
  assert.match(await c.say('Never mind'), /works for an hour/);
  pay(); await checkPayment('usr_ann', TXN);
  assert.ok(!/on Pro/.test(c.sent.at(-1)!), 'they are told by message');
  c.hangUp();
  const own = await phone('inbound');
  assert.match(await own.say('upgrade'), /^I've sent a link for your plan.*call me back/);
  own.hangUp();
  const mine = await phone();
  assert.match(await mine.say('my plan'), /You're on Pro\. I've sent a link/);
  mine.hangUp();
});

test('other numbers are not taken for a card', () => {
  for (const s of ['call me at 98200 00037', 'remind me at 4 30 on the 12th', 'my order is 1234']) assert.ok(!saysACard(s, false), s);
  assert.ok(!saysACard('remind me in 20 minutes', true));
  for (const s of ['done', "It's done", 'I have paid', 'okay, paid', "I'm done", 'payment completed']) assert.ok(claimsPaid(s), s);
  for (const s of ['done with the shopping list', 'have you paid', 'is it done?']) assert.ok(!claimsPaid(s), s);
});
