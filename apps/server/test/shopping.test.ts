import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+919800000001';
process.env.OWNER_NAME = 'Asha';
process.env.SHOPPING = 'on';

const { config } = await import('../src/config.ts');
const { ensureOwner, getUser, OWNER_ID } = await import('../src/core/users.ts');
const { all, run } = await import('../src/db/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { abilitiesFor } = await import('../src/abilities/index.ts');
const { createTask } = await import('../src/agent/tasks.ts');
const { rulesOf } = await import('../src/core/rules.ts');
const { findProducts, setCatalog } = await import('../src/stores/catalog.ts');
const { buildApp } = await import('../src/index.ts');

ensureOwner();
setAppsProvider({ configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }), connect: async () => ({ id: 'c', redirect_url: 'x' }), connections: async () => [], disconnect: async () => {} });
const app = await buildApp();
const user = () => getUser(OWNER_ID)!;

const variant = (over: object = {}) => ({
  title: 'Large', price: { amount: 49_900, currency: 'INR' }, checkout_url: 'https://teashop.example/cart/123:1?attribution=abc&_gsid=XyZ', availability: { available: true }, options: [{ name: 'Size', label: '250 g' }], rating: { value: 4.6, count: 210 },
  seller: { name: 'Tea Shop', url: 'https://teashop.example', domain: 'teashop.example' }, fulfillment: { methods: [{ options: [{ title: 'Express', total: { amount: 9900, currency: 'INR' } }, { title: 'Standard', total: { amount: 0, currency: 'INR' } }] }] }, ...over,
});
let asked: Record<string, never>[] = [], found: Array<{ title: string; variants: object[] }> = [];
setCatalog(async (q) => { asked.push(q as never); return { products: found as never }; });
beforeEach(() => { asked = []; found = [{ title: 'Green tea', variants: [variant()] }]; run("DELETE FROM kv WHERE key LIKE 'buy:%'"); config.SHOPPING = 'on'; });

test('a product comes with its shop, price, delivery and a short link that leads to the exact checkout', async () => {
  const [p] = await findProducts(user(), 'green tea');
  assert.deepEqual({ ...p, link: '' }, { name: 'Green tea', option: '250 g', shop: 'Tea Shop', price: '₹499', delivery: 'free (Standard)', rating: '4.6 of 5 from 210 reviews', condition: undefined, link: '' });
  assert.match(p!.link, /^https:\/\/example\.test\/buy\/[\w-]{12}$/);
  const r = await app.inject({ url: new URL(p!.link).pathname });
  assert.deepEqual([r.statusCode, r.headers.location], [302, 'https://teashop.example/cart/123:1?attribution=abc&_gsid=XyZ']);
});

test('only the search words, country and currency are sent', async () => {
  await findProducts(user(), 'green tea');
  assert.deepEqual(asked[0], { query: 'green tea', context: { address_country: 'IN', currency: 'INR' }, filters: { available: true, ships_to: { country: 'IN' } }, pagination: { limit: 10 } });
  assert.doesNotMatch(JSON.stringify(asked), /Asha|9800000001|usr_/);
});

test('a price limit counts in the user\'s own currency', async () => {
  found = [49_900, 50_000, 50_100].map((amount) => ({ title: `Tea ${amount}`, variants: [variant({ price: { amount, currency: 'INR' } })] }));
  assert.deepEqual((await findProducts(user(), 'tea', { max: 500 })).map((p) => p.name), ['Tea 49900', 'Tea 50000']);
  found.unshift({ title: 'Tea abroad', variants: [variant({ price: { amount: 1495, currency: 'USD' } })] });
  assert.deepEqual((await findProducts(user(), 'tea', { max: 500 })).map((p) => p.name), ['Tea 49900', 'Tea 50000'], "dollars can't be held against a limit in rupees");
  assert.equal((await findProducts(user(), 'tea')).at(-1)!.name, 'Tea abroad', 'shops at home come first');
  assert.ok(!('price' in (asked[0] as unknown as { filters: object }).filters), 'the search itself would read it as dollars');
});

test("links that don't lead to the shop itself, and things that are sold out, are left out", async () => {
  found = [
    { title: 'Other site', variants: [variant({ checkout_url: 'https://evil.example/cart/1:1' })] }, { title: 'Not https', variants: [variant({ checkout_url: 'http://teashop.example/cart/1:1' })] },
    { title: 'Sold out', variants: [variant({ availability: { available: false } })] }, { title: 'No link', variants: [variant({ checkout_url: undefined })] }, { title: 'Nobody', variants: [variant({ seller: {} })] }, { title: 'Empty', variants: [] },
  ];
  assert.deepEqual(await findProducts(user(), 'tea'), []);
  assert.equal(all("SELECT key FROM kv WHERE key LIKE 'buy:%'").length, 0);
});

test('old and made-up links say so, and lead nowhere', async () => {
  const [p] = await findProducts(user(), 'tea'), path = new URL(p!.link).pathname;
  run("UPDATE kv SET value = json_set(value, '$.expires', 1) WHERE key LIKE 'buy:%'");
  run("INSERT OR REPLACE INTO kv (key, value) VALUES ('other', ?)", JSON.stringify({ url: 'https://evil.example', expires: Date.now() + 1e6 }));
  for (const url of [path, '/buy/nothing', '/buy/other', '/buy/..%2Fother']) { const r = await app.inject({ url }); assert.ok([404, 410].includes(r.statusCode), url); assert.equal(r.headers.location, undefined); }
});

test('the assistant can only look: nothing is approved, ordered or offered while it is off', async () => {
  const job = () => ({ user: user(), task: createTask({ userId: OWNER_ID, prompt: 'buy tea', source: 'dashboard' }), rules: rulesOf(user()), connected: [], seen: [], searches: 0 });
  const j = job(), { find } = await abilitiesFor(j), a = find('find_to_buy')!;
  assert.ok(a && !a.acts);
  const r = await a.run({ query: 'green tea', max_price: 600 }, j) as { data: Array<{ price: string }> };
  assert.equal(r.data[0]!.price, '₹499');
  assert.equal(all('SELECT id FROM approvals').length, 0);
  assert.ok(!find('propose_order'), 'ordering needs a store that allows it');
  assert.match((await app.inject({ url: '/privacy' })).body, /Shopify/);
  config.SHOPPING = 'off';
  assert.equal((await abilitiesFor(job())).find('find_to_buy'), undefined);
  assert.doesNotMatch((await app.inject({ url: '/privacy' })).body, /Shopify/);
});

test('when the search is down the worker hears a plain reason', async () => {
  const w = console.warn; console.warn = () => {};
  setCatalog(async () => { throw new Error('secret-host refused'); });
  try { await assert.rejects(findProducts(user(), 'tea'), /isn't answering/); } finally { console.warn = w; }
});

test("Agent-O-Phone's own page for shops can be kept by them and names only what it does", async () => {
  const r = await app.inject({ url: '/.well-known/ucp' });
  assert.equal(r.statusCode, 200);
  assert.match(String(r.headers['cache-control']), /public, max-age=3600/);
  const { ucp } = r.json();
  assert.deepEqual(ucp.payment_handlers, {});
  assert.ok(!Object.keys(ucp.capabilities).some((c) => /checkout|order|cart/.test(c)));
});
