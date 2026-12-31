import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.ts';
import { PRO } from './plan.ts';

/**
 * The few calls Agent-O-Phone makes to Paddle, which takes the payment, handles tax and keeps the card. Agent-O-Phone never sees a card
 * number. The price is sent with each checkout, so nothing has to be set up in Paddle first.
 */
export interface PaddleTransaction {
  id: string; status: string; subscription_id: string | null; customer_id: string | null; custom_data: Record<string, unknown> | null; billed_at: string | null; created_at: string; currency_code: string;
  details?: { totals?: { grand_total?: string } }; payments?: Array<{ status: string; method_details?: { type?: string; card?: { type?: string; last4?: string } | null } | null }>;
}
export interface PaddleSubscription {
  id: string; status: string; customer_id: string; custom_data: Record<string, unknown> | null; next_billed_at: string | null; current_billing_period?: { ends_at: string } | null;
  scheduled_change?: { action: string; effective_at: string } | null; canceled_at?: string | null;
}
export interface PaddleApi {
  createTransaction(o: { userId: string; customerId?: string; trial: boolean }): Promise<PaddleTransaction>;
  transaction(id: string): Promise<PaddleTransaction>;
  payments(subscriptionId: string): Promise<PaddleTransaction[]>;
  invoice(transactionId: string): Promise<string>;
  subscription(id: string): Promise<PaddleSubscription>;
  portal(customerId: string, subscriptionId: string): Promise<string>;
  /** Ends it now: no further payments. */
  cancel(subscriptionId: string): Promise<void>;
}

async function api<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const base = config.PADDLE_ENV === 'production' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${config.PADDLE_API_KEY}`, 'paddle-version': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) });
  const j = await r.json().catch(() => ({})) as { data?: T; error?: { code?: string; detail?: string } };
  if (!r.ok || !j.data) throw new Error(`Paddle ${r.status} ${j.error?.code ?? ''}: ${j.error?.detail ?? 'no answer'}`);
  return j.data;
}

const live: PaddleApi = {
  createTransaction: ({ userId, customerId, trial }) => api('POST', '/transactions', {
    // `aop_user` is how we know whose it is, here and on the subscription it becomes.
    custom_data: { aop_user: userId }, ...(customerId ? { customer_id: customerId } : {}), currency_code: PRO.currency,
    items: [{ quantity: 1, price: {
      name: 'Pro, monthly', description: 'Agent-O-Phone Pro monthly', tax_mode: 'internal', // the price shown is all they pay
      unit_price: { amount: String(PRO.cents), currency_code: PRO.currency }, billing_cycle: { interval: 'month', frequency: 1 },
      ...(trial ? { trial_period: { interval: 'day', frequency: PRO.trialDays } } : {}), quantity: { minimum: 1, maximum: 1 },
      product: { name: 'Agent-O-Phone Pro', description: 'An assistant that calls, writes and books for you, and asks first.', tax_category: 'standard' },
    } }],
  }),
  transaction: (id) => api('GET', `/transactions/${id}`),
  payments: (id) => api('GET', `/transactions?subscription_id=${id}&status=billed,completed,past_due&order_by=created_at[DESC]&per_page=12`),
  invoice: async (id) => (await api<{ url: string }>('GET', `/transactions/${id}/invoice`)).url,
  subscription: (id) => api('GET', `/subscriptions/${id}`),
  portal: async (customer, subscription) => (await api<{ urls: { general: { overview: string } } }>('POST', `/customers/${customer}/portal-sessions`, { subscription_ids: [subscription] })).urls.general.overview,
  cancel: async (id) => { await api('POST', `/subscriptions/${id}/cancel`, { effective_from: 'immediately' }); },
};
let current = live;
export const paddle = () => current;
export const setPaddle = (p: PaddleApi | null) => { current = p ?? live; };

/** Paddle signs what it sends: "ts=...;h1=...". Old or altered messages are refused. */
export function signedByPaddle(header: string | undefined, raw: string, secret = config.PADDLE_WEBHOOK_SECRET): boolean {
  const { ts, h1 } = Object.fromEntries((header ?? '').split(';').map((p) => p.split('=') as [string, string]));
  if (!secret || !ts || !h1 || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const a = Buffer.from(h1, 'hex'), b = createHmac('sha256', secret).update(`${ts}:${raw}`).digest();
  return a.length === b.length && timingSafeEqual(a, b);
}
