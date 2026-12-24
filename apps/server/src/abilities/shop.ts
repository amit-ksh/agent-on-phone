import { CreateApprovalRequest } from '@pah/core';
import { createApproval } from '../approvals/engine.ts';
import { taskEvent } from '../agent/tasks.ts';
import { money } from '../core/rules.ts';
import { priceOrder, readyStores } from '../stores/index.ts';
import { timeToDecide, type Ability } from './types.ts';

const haveStore = async (j: { user: { id: string } }) => (await readyStores(j.user.id)).length > 0;

/** Ordering from stores the user has signed in to. Only offered when there is one. */
export const shop: Ability[] = [
  {
    available: haveStore,
    tool: { name: 'find_products', description: 'Search the stores the user can order from. Returns product ids, names and prices.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    async run(a, j) {
      taskEvent(j.task.id, 'tool', `Looking for ${a.query} in stores`);
      return { data: await Promise.all((await readyStores(j.user.id)).map(async (s) => ({ store: s.id, products: (await s.search(j.user.id, String(a.query))).slice(0, 8).map((p) => ({ id: p.id, name: p.name, price: money(p.price_cents, p.currency), in_stock: p.in_stock })) }))) };
    },
  },
  {
    acts: true,
    available: haveStore,
    tool: { name: 'propose_order', description: 'Prepare an order for the user\'s approval. The store sets the prices, fees and address. Nothing is bought until they approve on a call.', parameters: { type: 'object', properties: { store: { type: 'string' }, items: { type: 'array', items: { type: 'object', properties: { id: { type: 'string', description: 'From find_products' }, qty: { type: 'integer' } }, required: ['id', 'qty'] } }, summary: { type: 'string' } }, required: ['store', 'items', 'summary'] } },
    async run(a, j) {
      const items = (Array.isArray(a.items) ? a.items : []).map((i: { id: unknown; qty: unknown }) => ({ id: String(i.id), qty: Math.trunc(Number(i.qty)) || 1 }));
      const payload = await priceOrder(j.user.id, String(a.store), items);
      const req = CreateApprovalRequest.parse({ summary: String(a.summary).slice(0, 500), action: { type: 'order', payload }, options: ['approve', 'cancel'], expires_in: Math.min(timeToDecide(j), 3600) });
      return { asked: await createApproval({ ...req, userId: j.user.id, taskId: j.task.id, deferAsk: !!j.goal, prepared: true }), note: `Prepared an order from ${payload.store_name}` };
    },
  },
];
