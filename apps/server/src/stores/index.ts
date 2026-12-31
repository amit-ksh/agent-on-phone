import type { OrderPayload } from '@pah/core';
import { ApiError } from '../core/errors.ts';
import { money } from '../core/rules.ts';

/**
 * Shops Agent-O-Phone can order from. A store is one entry here: it says what's in the cart and what it costs, and places the
 * order. Buying is always an approval (type "order"), on a call with a code, within the user's limit.
 *
 * None is switched on yet: a store is only added once it allows outside assistants to order (docs/12).
 */
export interface Product { id: string; name: string; price_cents: number; currency: string; in_stock: boolean }
export interface Store {
  id: string;
  name: string;
  /** Whether this user has signed in to the store. */
  ready(userId: string): Promise<boolean>;
  search(userId: string, query: string): Promise<Product[]>;
  /** Puts exactly these items in the cart and returns the store's own prices, fees, total, address and way to pay. */
  price(userId: string, items: Array<{ id: string; qty: number }>): Promise<Omit<OrderPayload, 'store' | 'store_name'>>;
  place(userId: string, order: OrderPayload): Promise<{ order_id: string; arrives?: string }>;
}

const stores = new Map<string, Store>();
export const addStore = (s: Store) => { stores.set(s.id, s); };
export const readyStores = async (userId: string) => (await Promise.all([...stores.values()].map(async (s) => ((await s.ready(userId).catch(() => false)) ? s : null)))).filter((s): s is Store => !!s);
const storeOf = (id: string) => { const s = stores.get(id); if (!s) throw new ApiError(422, 'unknown_store', 'Agent-O-Phone can\'t order from that store'); return s; };

/** The order exactly as the store prices it now. */
export async function priceOrder(userId: string, store: string, items: Array<{ id: string; qty: number }>): Promise<OrderPayload> {
  const s = storeOf(store);
  return { store: s.id, store_name: s.name, ...await s.price(userId, items) };
}

const same = (a: OrderPayload, b: OrderPayload) => {
  const shape = (o: OrderPayload) => JSON.stringify([o.currency, o.total_cents, o.address, o.pay_with, [...o.items].sort((x, y) => x.id.localeCompare(y.id)).map((i) => [i.id, i.name, i.qty, i.price_cents]), o.fees.map((f) => [f.label, f.cents])]);
  return shape(a) === shape(b);
};

/** Places an approved order, but only if the store would still sell exactly that, for exactly that, to that address. */
export async function placeOrder(userId: string, order: OrderPayload) {
  const s = storeOf(order.store);
  const today = await priceOrder(userId, order.store, order.items.map(({ id, qty }) => ({ id, qty })));
  if (!same(order, today)) {
    const why = today.total_cents !== order.total_cents ? `the total is now ${money(today.total_cents, today.currency)} instead of ${money(order.total_cents, order.currency)}` : 'the order changed at the store';
    return { status: 'failed', error: `${why}, so nothing was ordered` };
  }
  try {
    const r = await s.place(userId, order);
    return { status: 'succeeded', order_id: r.order_id, arrives: r.arrives ?? null };
  } catch (e) {
    // It may or may not have gone through. It's never tried again by itself.
    return { status: 'unconfirmed', error: (e as Error).message.slice(0, 300) };
  }
}
