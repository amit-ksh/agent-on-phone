import { APP_HEARD } from '@pah/core';
import { config } from '../config.ts';
import { one } from '../db/index.ts';

/** What each plan gives. The price here is what Paddle is asked to charge. */
export const PRO = { name: 'Pro', cents: 1200, currency: 'USD', price: '$12', trialDays: 14 } as const;
export const PLANS = {
  free: { id: 'free', name: 'Free', price: '$0', calls: 50, apps: 3 as number | null, more: 1, people: 1 },
  pro: { id: 'pro', name: PRO.name, price: PRO.price, calls: 500, apps: null as number | null, more: 4, people: 5 },
};
export type PlanId = keyof typeof PLANS;

export interface Subscription { user_id: string; subscription_id: string; customer_id: string; status: string; renews_at: string | null; ends_at: string | null; updated_at: string }
export const subscriptionOf = (userId: string) => one<Subscription>('SELECT * FROM subscriptions WHERE user_id = ?', userId);

/** A payment that failed keeps Pro while Paddle tries the card again; it ends when Paddle says the subscription is over. */
const PAID = ['trialing', 'active', 'past_due'];
export const isPro = (userId: string) => PAID.includes(subscriptionOf(userId)?.status ?? '');
export const planOf = (userId: string) => PLANS[isPro(userId) ? 'pro' : 'free'];
export const billingOn = () => !!config.PADDLE_API_KEY && !!config.PADDLE_CLIENT_TOKEN;
/** The whole message asks for the plan: "upgrade", "go pro", "my plan". The same words work in a chat and on a call. */
export const asksForPlan = (text: string) => new RegExp(String.raw`^\W*((please|i want to|i'd like to|i would like to|can i|could i|let me|can you|yes|okay|ok),? )*(upgrade( me)?( and pay)?( (to|for) ((the|${APP_HEARD}) )*(pro|paid)( plan)?)?|(go|get|buy|take|pay for|subscribe to|switch to) ((the|${APP_HEARD}) )*(pro|paid plan)( plan)?|my plan|billing|manage (my )?plan|cancel pro)( now)?( please)?\W*$`, 'i').test(text);
/** Said when a limit of the free plan is reached. */
export const upgradeHint = (userId: string) => (billingOn() && !isPro(userId) ? ' Reply UPGRADE for more with Pro.' : '');
