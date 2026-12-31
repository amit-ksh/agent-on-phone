import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { config, publicUrl } from '../config.ts';
import { ApiError } from '../core/errors.ts';
import { money, rulesOf } from '../core/rules.ts';
import type { User } from '../core/users.ts';
import { one, run } from '../db/index.ts';

/**
 * Finding things to buy in the shops that run on Shopify, through its public product search for assistants
 * (shopify.dev/docs/agents/catalog). Agent-O-Phone only finds: each result has a link to the shop's own checkout, where the
 * person sees the final price and pays. Nothing is ordered, put in a cart or paid by Agent-O-Phone, so nothing needs a yes.
 *
 * Only the search words and the country are sent, never who is asking.
 */
export const shoppingOn = () => config.SHOPPING === 'on';

const VERSION = '2026-08-25';
const SEARCH = 'https://catalog.shopify.com/api/ucp/mcp';
const TOKEN = 'https://api.shopify.com/auth/access_token';
/** Shopify reads this page to know which assistant is asking, so it needs a public address; without one, its own example is used. */
const EXAMPLE = `https://shopify.dev/ucp/agent-profiles/examples/${VERSION}/valid-with-capabilities.json`;
const profileUrl = () => (config.PUBLIC_BASE_URL?.startsWith('https://') ? publicUrl('/.well-known/ucp') : EXAMPLE);
const part = (spec: string, schema: string, more = {}) => [{ version: VERSION, spec, schema, ...more }];
const PROFILE = {
  ucp: {
    version: VERSION,
    services: { 'dev.ucp.shopping': part(`https://ucp.dev/${VERSION}/specification/overview`, `https://ucp.dev/${VERSION}/services/shopping/mcp.openrpc.json`, { transport: 'mcp' }) },
    capabilities: {
      'dev.ucp.shopping.catalog.search': part(`https://ucp.dev/${VERSION}/specification/catalog/search`, `https://ucp.dev/${VERSION}/schemas/shopping/catalog_search.json`),
      'dev.ucp.shopping.catalog.lookup': part(`https://ucp.dev/${VERSION}/specification/catalog/lookup`, `https://ucp.dev/${VERSION}/schemas/shopping/catalog_lookup.json`),
      'dev.ucp.shopping.permalink': part(`https://ucp.dev/${VERSION}/specification/permalink/`, `https://ucp.dev/${VERSION}/schemas/shopping/permalink.json`),
      'dev.shopify.catalog.global': part('https://shopify.dev/docs/agents/catalog/global-catalog', `https://shopify.dev/ucp/schemas/${VERSION}/shopify_catalog_global.json`, { extends: ['dev.ucp.shopping.catalog.lookup', 'dev.ucp.shopping.catalog.search'] }),
    },
    payment_handlers: {},
  },
};

interface Money { amount: number; currency: string }
interface Variant {
  title?: string; price?: Money; checkout_url?: string; condition?: string[]; availability?: { available?: boolean }; options?: Array<{ name: string; label: string }>; rating?: { value: number; count: number };
  seller?: { name?: string; url?: string; domain?: string }; fulfillment?: { methods?: Array<{ options?: Array<{ title?: string; total?: Money; free_threshold?: Money }> }> };
}
export interface Found { name: string; option?: string; shop: string; price: string; delivery?: string; rating?: string; condition?: string; link: string }

export type Ask = (args: object) => Promise<{ products?: Array<{ title?: string; variants?: Variant[] }> }>;
let token: { value: string; until: number } | undefined;
/** With an id from Shopify's Dev Dashboard Agent-O-Phone has its own request limit; without, it shares one with everybody. */
async function bearer(): Promise<Record<string, string>> {
  if (!config.SHOPIFY_CLIENT_ID || !config.SHOPIFY_CLIENT_SECRET) return {};
  if (!token || token.until < Date.now()) {
    const res = await fetch(TOKEN, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: config.SHOPIFY_CLIENT_ID, client_secret: config.SHOPIFY_CLIENT_SECRET, grant_type: 'client_credentials' }), signal: AbortSignal.timeout(10_000) });
    const { access_token } = (await res.json().catch(() => ({}))) as { access_token?: string };
    if (!res.ok || !access_token) throw new Error(`Shopify refused SHOPIFY_CLIENT_ID (${res.status})`);
    token = { value: access_token, until: Date.now() + 50 * 60_000 }; // it lasts an hour
  }
  return { authorization: `Bearer ${token.value}` };
}
let ask: Ask = async (catalog) => {
  const res = await fetch(SEARCH, {
    method: 'POST', headers: { 'content-type': 'application/json', ...await bearer() }, signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_catalog', arguments: { meta: { 'ucp-agent': { profile: profileUrl() } }, catalog } } }),
  });
  const r = (await res.json().catch(() => ({}))) as { result?: { structuredContent?: Awaited<ReturnType<Ask>> }; error?: { message?: string; data?: { content?: string } } };
  if (!r.result?.structuredContent) throw new Error(`product search answered ${res.status}: ${r.error?.data?.content ?? r.error?.message ?? 'nothing'}`);
  return r.result.structuredContent;
};
export const setCatalog = (a: Ask) => { ask = a; };

const LINK_MS = 7 * 24 * 3600_000;
const hostOf = (url?: string) => { try { const u = new URL(url ?? ''); return u.protocol === 'https:' && !u.username ? u.hostname.toLowerCase() : null; } catch { return null; } };
/** A checkout link is long, and one changed letter would buy something else, so the AI only ever handles a short one. */
function buyLink(userId: string, url: string): string {
  if (!config.PUBLIC_BASE_URL) return url;
  const id = randomBytes(9).toString('base64url');
  run('INSERT INTO kv (key, value) VALUES (?, ?)', `buy:${id}`, JSON.stringify({ url, userId, expires: Date.now() + LINK_MS }));
  return publicUrl(`/buy/${id}`);
}

export async function findProducts(user: User, query: string, o: { max?: number; limit?: number } = {}): Promise<Found[]> {
  const cap = o.max && o.max > 0 ? Math.round(o.max * 100) : undefined; // the search only understands limits in dollars, so others are applied here
  const country = parsePhoneNumberFromString(user.phone ?? '')?.country, { currency } = rulesOf(user).spend_limit;
  const r = await ask({
    query: query.slice(0, 200), context: { ...(country ? { address_country: country } : {}), currency },
    filters: { available: true, ...(country ? { ships_to: { country } } : {}), ...(cap && currency === 'USD' ? { price: { max: cap } } : {}) },
    pagination: { limit: 10 },
  }).catch((e) => { console.warn('[shopping]', (e as Error).message); throw new ApiError(502, 'no_search', "the product search isn't answering right now"); });
  const found = (r.products ?? []).flatMap((p) => {
    const v = p.variants?.[0], shop = v?.seller?.name?.trim(), host = hostOf(v?.checkout_url);
    // The link has to lead to the shop it says it's from.
    if (!v?.price || !shop || !host || ![hostOf(v.seller?.url), v.seller?.domain?.toLowerCase()].includes(host) || v.availability?.available === false) return [];
    if (cap && (v.price.currency !== currency || v.price.amount > cap)) return []; // a price in other money can't be held against a limit
    const ship = v.fulfillment?.methods?.flatMap((m) => m.options ?? []).filter((s) => s.total).sort((a, b) => a.total!.amount - b.total!.amount)[0];
    return [{
      local: v.price.currency === currency, name: String(p.title ?? v.title ?? 'Product').slice(0, 140), option: v.options?.map((x) => x.label).join(', ').slice(0, 80) || undefined, shop: shop.slice(0, 80), price: money(v.price.amount, v.price.currency),
      delivery: ship && `${ship.total!.amount ? money(ship.total!.amount, ship.total!.currency) : 'free'}${ship.title ? ` (${ship.title.slice(0, 60)})` : ''}`,
      rating: v.rating?.count ? `${v.rating.value} of 5 from ${v.rating.count} reviews` : undefined, condition: v.condition?.includes('secondhand') ? 'second-hand' : undefined, link: v.checkout_url!,
    }];
  });
  // Shops that sell in the person's own currency first: the others are usually abroad, with high delivery costs.
  return found.sort((a, b) => Number(b.local) - Number(a.local)).slice(0, o.limit ?? 6).map(({ local: _, ...f }) => ({ ...f, link: buyLink(user.id, f.link) }));
}

export async function shoppingRoutes(app: FastifyInstance) {
  app.get('/.well-known/ucp', async (_req, reply) => reply.header('cache-control', 'public, max-age=3600').send(PROFILE));
  /** Leads to the shop's checkout. Opening it (or a preview of it) buys nothing. */
  app.get<{ Params: { id: string } }>('/buy/:id', async (req, reply) => {
    const row = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', `buy:${req.params.id}`);
    const b = row && (JSON.parse(row.value) as { url: string; expires: number });
    if (b && b.expires > Date.now()) return reply.header('cache-control', 'no-store').redirect(b.url);
    return reply.code(410).type('text/html').send('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link too old</title><body style="font:18px/1.6 system-ui,sans-serif;max-width:520px;margin:15vh auto;padding:0 20px"><h1 style="font-size:26px">This link is too old</h1><p>Prices change, so links to shops work for a week. Ask your assistant to look again.</p></body></html>');
  });
}
