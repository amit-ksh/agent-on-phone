import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config, publicUrl } from '../config.ts';
import { ApiError } from '../core/errors.ts';
import { csp } from '../core/harden.ts';
import { TO_OTHERS } from '../core/limits.ts';
import { getUser } from '../core/users.ts';
import { audit, now, one, run } from '../db/index.ts';
import { page } from '../integrations/connect.ts';
import { enqueue, enqueueOnce, registerJob } from '../jobs/queue.ts';
import { messageUser } from '../notify/index.ts';
import { onLiveCall, paidOnCall } from '../voice/live.ts';
import { paddle, signedByPaddle, type PaddleSubscription } from './paddle.ts';
import { billingOn, isPro, planOf, PLANS, PRO, subscriptionOf } from './plan.ts';

/**
 * Agent-O-Phone Pro, paid through Paddle.
 *
 * What the browser says about a payment is never believed: after a checkout Agent-O-Phone asks Paddle itself, and only accepts a
 * subscription that carries this user's id. It works without webhooks (there is no fixed address yet); one only makes it faster.
 */
const CHECK_EVERY_S = 10;
/** Someone waiting on the phone hears it sooner. */
const checkAgainIn = (userId: string) => (onLiveCall(userId) ? 3 : CHECK_EVERY_S);
const CHECK_FOR_MS = 45 * 60_000;
const STALE_MS = 10 * 60_000;
const MONTH_MS = 30 * 24 * 3600_000;
const checkoutKey = (userId: string) => `checkout:${userId}`;
const ID = /^(txn|sub)_[a-z0-9]{20,40}$/;
const needsBilling = () => { if (!billingOn()) throw new ApiError(503, 'billing_off', "Paid plans aren't available right now."); };
const ownerIn = (d: Record<string, unknown> | null) => (typeof d?.aop_user === 'string' ? d.aop_user : undefined);

/** Starts a payment for Pro, or goes on with the one they opened a moment ago. */
export async function startCheckout(userId: string): Promise<{ transaction_id: string; client_token: string; environment: string }> {
  needsBilling();
  if (isPro(userId)) throw new ApiError(409, 'already_pro', "You're already on Pro.");
  const open = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', checkoutKey(userId));
  const last = open && (JSON.parse(open.value) as { id: string; at: number });
  let id = last && Date.now() - last.at < CHECK_FOR_MS ? last.id : undefined;
  if (!id) {
    const before = subscriptionOf(userId);
    try { ({ id } = await paddle().createTransaction({ userId, customerId: before?.customer_id, trial: !before })); }
    catch (e) { console.error('[billing]', (e as Error).message); throw new ApiError(502, 'billing_failed', "The payment page couldn't be opened. Please try again in a minute."); }
    run('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)', checkoutKey(userId), JSON.stringify({ id, at: Date.now() }));
    enqueue('billing.check', { userId, transactionId: id, until: Date.now() + CHECK_FOR_MS }, { delaySeconds: checkAgainIn(userId), maxAttempts: 3 });
  }
  return { transaction_id: id, client_token: config.PADDLE_CLIENT_TOKEN!, environment: config.PADDLE_ENV };
}

/** Asks Paddle whether a checkout was paid. Returns true once they are on Pro. */
export async function checkPayment(userId: string, transactionId: string): Promise<boolean> {
  if (isPro(userId)) return true;
  if (!ID.test(transactionId)) throw new ApiError(400, 'bad_id', 'Unknown payment.');
  const t = await paddle().transaction(transactionId);
  if (ownerIn(t.custom_data) !== userId) throw new ApiError(404, 'not_found', 'Unknown payment.');
  if (!t.subscription_id) return false;
  save(await paddle().subscription(t.subscription_id));
  return isPro(userId);
}

/** "I've paid", said on a call: asks Paddle about the page they opened. Null when they haven't opened it yet. */
export async function checkOpenPayment(userId: string): Promise<boolean | null> {
  if (isPro(userId)) return true;
  const open = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', checkoutKey(userId));
  return open ? checkPayment(userId, (JSON.parse(open.value) as { id: string }).id) : null;
}

/** Keeps what Paddle says about a subscription, for the user it was made for. */
function save(s: PaddleSubscription) {
  const userId = ownerIn(s.custom_data);
  if (!userId || !getUser(userId)) return; // not one of ours
  const old = subscriptionOf(userId), was = isPro(userId);
  // An old, cancelled subscription must not take the place of the one that is paid for now.
  if (old && old.subscription_id !== s.id && was) return;
  const ends = s.scheduled_change?.action === 'cancel' ? s.scheduled_change.effective_at : null;
  run(`INSERT INTO subscriptions (user_id, subscription_id, customer_id, status, renews_at, ends_at, updated_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT (user_id) DO UPDATE SET subscription_id = excluded.subscription_id, customer_id = excluded.customer_id, status = excluded.status, renews_at = excluded.renews_at, ends_at = excluded.ends_at, updated_at = excluded.updated_at`,
    userId, s.id, s.customer_id, s.status, s.next_billed_at ?? s.current_billing_period?.ends_at ?? null, ends, now());
  const is = isPro(userId);
  if (is) run('DELETE FROM kv WHERE key = ?', checkoutKey(userId));
  if (is === was) return;
  audit({ userId, event: is ? 'plan.started' : 'plan.ended', actor: 'system', detail: { status: s.status } });
  // Said at once if they are on the phone, and written down as well.
  if (is) paidOnCall(userId, `It went through: you're on Pro now${s.status === 'trialing' ? `, free for ${PRO.trialDays} days and then ${PRO.price} a month` : ''}. You have ${PLANS.pro.calls} calls a month and can connect any app.`);
  void messageUser(userId, is ? `Agent-O-Phone: you're on Pro now${s.status === 'trialing' ? `, free for ${PRO.trialDays} days` : ''}. You have ${PLANS.pro.calls} calls a month and can connect any app.`
    : `Agent-O-Phone: your Pro plan has ended, so you're on Free. Everything I know is still here.`, { subject: is ? "You're on Agent-O-Phone Pro" : 'Your Pro plan ended' }).catch(() => {});
}

export async function refresh(userId: string): Promise<void> {
  const s = subscriptionOf(userId);
  if (s && billingOn()) save(await paddle().subscription(s.subscription_id));
}

/** Everything the billing page shows. */
export async function billingView(userId: string) {
  const old = subscriptionOf(userId);
  if (old && Date.now() - Date.parse(old.updated_at) > STALE_MS) await refresh(userId).catch((e) => console.warn('[billing]', (e as Error).message));
  const s = subscriptionOf(userId), plan = planOf(userId);
  const paid = s && billingOn() ? await paddle().payments(s.subscription_id).catch(() => []) : [];
  const card = paid.flatMap((t) => t.payments ?? []).find((p) => p.method_details?.card)?.method_details?.card;
  return {
    available: billingOn(), test: config.PADDLE_ENV !== 'production', plan: plan.id, plans: Object.values(PLANS).map(({ id, name, price, calls, apps }) => ({ id, name, price, calls, apps })), trial_days: s ? 0 : PRO.trialDays,
    status: s?.status ?? null, renews_at: s && isPro(userId) && !s.ends_at ? s.renews_at : null, ends_at: isPro(userId) ? s?.ends_at ?? null : null,
    card: card?.last4 ? { brand: card.type ?? 'Card', last4: card.last4 } : null, usage: usageOf(userId),
    invoices: paid.map((t) => ({ id: t.id, date: t.billed_at ?? t.created_at, amount: money(t.details?.totals?.grand_total, t.currency_code), status: t.status === 'completed' ? 'paid' : 'open' })),
  };
}
const money = (minor: string | undefined, currency: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(minor ?? 0) / (['JPY', 'KRW', 'CLP', 'VND'].includes(currency) ? 1 : 100));

export function usageOf(userId: string) {
  const from = new Date(Date.now() - MONTH_MS).toISOString();
  const c = one<{ calls: number; seconds: number | null }>(`SELECT COUNT(*) calls, SUM(duration_s) seconds FROM calls WHERE user_id = ? AND direction = 'outbound' AND NOT ${TO_OTHERS} AND created_at > ?`, userId, from)!;
  return { calls: c.calls, minutes: Math.ceil((c.seconds ?? 0) / 60), tasks: one<{ n: number }>("SELECT COUNT(*) n FROM tasks WHERE user_id = ? AND created_at > ?", userId, from)!.n, period_start: from };
}

/** Paddle's own page to change the card, see invoices or cancel. The address is made new each time and never kept. */
export async function portalUrl(userId: string): Promise<string> {
  needsBilling();
  const s = subscriptionOf(userId);
  if (!s) throw new ApiError(409, 'no_plan', "You don't have a paid plan.");
  return paddle().portal(s.customer_id, s.subscription_id);
}
export async function invoiceUrl(userId: string, transactionId: string): Promise<string> {
  const s = subscriptionOf(userId);
  if (!s || !ID.test(transactionId)) throw new ApiError(404, 'not_found', 'That invoice no longer exists.');
  const t = await paddle().transaction(transactionId);
  if (t.subscription_id !== s.subscription_id) throw new ApiError(404, 'not_found', 'That invoice no longer exists.');
  return paddle().invoice(transactionId);
}

/* ── From a phone: a link instead of the dashboard ──────── */

const LINK_MS = 60 * 60_000;
const linkKey = (token: string) => `pay:${createHash('sha256').update(token).digest('hex')}`;

/** Sends a private link to pay for Pro, or to manage it for someone who already has it. False when billing is off. */
export async function sendPlanLink(userId: string): Promise<'pay' | 'manage' | false> {
  if (!billingOn()) return false;
  const token = randomBytes(24).toString('base64url'), path = `/pay/${token}`;
  run("DELETE FROM kv WHERE key LIKE 'pay:%' AND json_extract(value, '$.expires') < ?", Date.now());
  run('INSERT INTO kv (key, value) VALUES (?, ?)', linkKey(token), JSON.stringify({ userId, expires: Date.now() + LINK_MS }));
  const url = config.PUBLIC_BASE_URL ? publicUrl(path) : `http://localhost:${config.PORT}${path}`;
  const s = subscriptionOf(userId);
  const has = isPro(userId);
  await messageUser(userId, has ? `Agent-O-Phone: change your card or cancel Pro here: ${url}\nThe link is only for you and works for an hour.`
    : `Agent-O-Phone: Pro is ${PRO.price} a month${s ? '' : `, free for the first ${PRO.trialDays} days`}: ${PLANS.pro.calls} calls a month and any app. Start here: ${url}\nThe link is only for you and works for an hour.`, { subject: 'Your Agent-O-Phone plan' });
  return has ? 'manage' : 'pay';
}

const payPage = (nonce: string, o: { transaction: string; token: string; environment: string; trial: boolean }) => page('Agent-O-Phone Pro',
  `${PRO.price} a month${o.trial ? `, free for the first ${PRO.trialDays} days` : ''}. ${PLANS.pro.calls} calls a month and any app. Cancel any time.`,
  `<button id="go" style="margin-top:12px;padding:12px 20px;border:0;border-radius:999px;background:#24222c;color:#fff;font:inherit;cursor:pointer">Continue to payment</button><p id="done" role="status" style="color:#4d4a58"></p>
<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>
<script nonce="${nonce}">
const o = ${JSON.stringify(o).replace(/</g, '\\u003c')}, done = document.getElementById('done'), go = document.getElementById('go');
const open = () => Paddle.Checkout.open({ transactionId: o.transaction });
if (window.Paddle) {
  if (o.environment !== 'production') Paddle.Environment.set('sandbox');
  Paddle.Initialize({ token: o.token, eventCallback: (e) => { if (e.name === 'checkout.completed') { go.remove(); done.textContent = "Thank you! I'll tell you as soon as Pro is on. You can close this page."; } } });
  go.onclick = open; open();
} else { go.disabled = true; done.textContent = "The payment page couldn't load. Check your connection and reload."; }
</script>`);

export async function billingRoutes(app: FastifyInstance) {
  app.get<{ Params: { token: string } }>('/pay/:token', async (req, reply) => {
    reply.type('text/html').header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const row = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', linkKey(req.params.token));
    const link = row && (JSON.parse(row.value) as { userId: string; expires: number });
    if (!link || link.expires < Date.now()) return reply.code(410).send(page('This link has expired', 'Send me UPGRADE on WhatsApp to get a new one.'));
    try {
      if (isPro(link.userId)) return reply.redirect(await portalUrl(link.userId));
      const trial = !subscriptionOf(link.userId), c = await startCheckout(link.userId);
      const nonce = randomBytes(16).toString('base64url');
      return reply.header('content-security-policy', csp(nonce)).send(payPage(nonce, { transaction: c.transaction_id, token: c.client_token, environment: c.environment, trial }));
    } catch (e) {
      console.error('[billing]', (e as Error).message);
      return reply.code(502).send(page("That didn't work", 'Please open the link again in a minute.'));
    }
  });

  app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));
    /** Paddle says something changed. Only the id is used: what is true is asked from Paddle again. */
    scope.post('/webhooks/paddle', async (req, reply) => {
      const raw = req.body as string;
      if (!signedByPaddle(req.headers['paddle-signature'] as string | undefined, raw)) return reply.code(401).send({ error: 'bad signature' });
      const e = JSON.parse(raw) as { event_type?: string; data?: { id?: string } };
      if (e.event_type?.startsWith('subscription.') && ID.test(e.data?.id ?? '')) enqueueOnce('billing.sync', { subscriptionId: e.data!.id });
      return reply.code(204).send();
    });
  });
}

const DAY_S = 24 * 3600;
export function registerBillingJobs() {
  /** After a checkout was opened: has it been paid? */
  registerJob('billing.check', async (p: { userId: string; transactionId: string; until: number }) => {
    if (await checkPayment(p.userId, p.transactionId)) return;
    if (Date.now() < p.until) enqueue('billing.check', p, { delaySeconds: checkAgainIn(p.userId), maxAttempts: 3 });
  });
  registerJob('billing.sync', async ({ subscriptionId }: { subscriptionId: string }) => save(await paddle().subscription(subscriptionId)));
  /** Once a day, so a renewal, a failed card or a cancellation is noticed even without webhooks. */
  registerJob('billing.daily', async () => {
    enqueueOnce('billing.daily', {}, { delaySeconds: DAY_S });
    for (let after = ''; ;) {
      const s = one<{ user_id: string }>("SELECT user_id FROM subscriptions WHERE status != 'canceled' AND user_id > ? ORDER BY user_id LIMIT 1", after);
      if (!s) return;
      after = s.user_id;
      await refresh(after).catch((e) => console.warn('[billing]', (e as Error).message));
    }
  });
  if (billingOn()) enqueueOnce('billing.daily', {}, { delaySeconds: 60 });
}
