import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.TREG_TOKEN = 'test-token';
process.env.TREG_DAILY_USD = '0.03';

const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { compact, findLookups, LOOKUPS, lookupSpend, runLookup } = await import('../src/agent/lookups.ts');

/** A stand-in for treg.to: serves the catalogue entries and records every paid call. */
const calls: { url: URL; init: RequestInit }[] = [];
let answer: () => Response = () => Response.json({ best_flights: [{ price: 210 }] }, { headers: { 'x-treg-cost-micro': '15000' } });
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = new URL(String(input));
  assert.equal(url.host, 'treg.to', 'nothing else may be contacted');
  if (url.pathname.startsWith('/catalog/endpoints/')) {
    const flights = url.pathname.endsWith('google-flights');
    return Response.json({ endpoint: flights
      ? { method: 'GET', cost: { usd: 0.015 }, input: { queryParams: { engine: { type: 'string', required: true }, departure_id: { type: 'string', required: true, example: 'CDG' }, arrival_id: { type: 'string', required: true } } } }
      : { method: 'POST', cost: { usd: 0.001 }, input: { body: { query: { type: 'string', required: true } } } } });
  }
  calls.push({ url, init });
  return answer();
}) as typeof fetch;

before(() => { ensureOwner(); });
afterEach(() => { calls.length = 0; });
const flight = (input: object, taskId = 't1') => runLookup({ userId: OWNER_ID, taskId, lookup: 'serpapi.google-flights', input: { departure_id: 'SFO', arrival_id: 'JFK', ...input } });

test('only the checked lookups can run; treg tools that act on websites are refused without a request', async () => {
  for (const lookup of ['tinyfish.web.agent.run', 'agentline.calls.create', 'treg.people.search', '__proto__', 'toString']) {
    assert.match((await runLookup({ userId: OWNER_ID, taskId: 't1', lookup, input: {} })).error ?? '', /unknown lookup/);
  }
  assert.equal(calls.length, 0);
  assert.ok(Object.keys(LOOKUPS).every((id) => !/agent|people|linkedin\.user|email|phone/.test(id)));
});

test('Agent-O-Phone fixes the engine, drops undeclared inputs and asks for what is missing', async () => {
  const r = await flight({ engine: 'google_ads', api_key: 'x' });
  assert.deepEqual(r.result, { best_flights: [{ price: 210 }] });
  const { url, init } = calls[0]!;
  assert.equal(url.searchParams.get('engine'), 'google_flights');
  assert.equal(url.searchParams.has('api_key'), false);
  assert.equal(new Headers(init.headers).get('x-treg-token'), 'test-token');
  assert.equal(url.search.includes('test-token'), false, 'the token never goes in a url');
  assert.match((await runLookup({ userId: OWNER_ID, taskId: 't1', lookup: 'serpapi.google-flights', input: {} })).error!, /missing: departure_id, arrival_id/);
  assert.equal(calls.length, 1);
});

test('spending is counted, each call is capped at what is left, and the daily budget stops lookups', async () => {
  assert.equal(lookupSpend(OWNER_ID), 0.015);
  await flight({}, 't2');
  assert.equal(new Headers(calls[0]!.init.headers).get('x-treg-route-max-cost'), '0.015000');
  assert.equal(lookupSpend(OWNER_ID), 0.03);
  assert.match((await flight({}, 't3')).error!, /budget is used up/);
  assert.equal(calls.length, 1);
  assert.equal(lookupSpend('someone_else'), 0, 'budgets are per user');
});

test("treg's own refusals never show the balance or a top-up link to the model", async () => {
  answer = () => Response.json({ error: 'insufficient_balance', balance_micro: 12, topup_url: 'https://treg.to/pay' }, { status: 402, headers: { 'x-treg-error': '1' } });
  const quiet = console.error; console.error = () => {};
  const r = await runLookup({ userId: 'user_b', taskId: 't4', lookup: 'crawl4ai.indeed.search.jobs', input: { query: 'go' } });
  console.error = quiet;
  assert.doesNotMatch(JSON.stringify(r), /balance|pay/);
  assert.match(r.error!, /unavailable/);
});

test('a large answer is cut to whole records that fit, and a source that is down points to another lookup', async () => {
  answer = () => Response.json({ jobs: Array.from({ length: 40 }, (_, i) => ({ id: i, title: 'Engineer', description: 'x'.repeat(3000), about: 'y'.repeat(3000), city: 'z'.repeat(900) })) });
  const search = () => runLookup({ userId: 'user_c', taskId: 't5', lookup: 'crawl4ai.indeed.search.jobs', input: { query: 'go' } });
  const { jobs } = (await search()).result as { jobs: { id: number }[] };
  assert.ok(jobs.length >= 5 && JSON.stringify(jobs).length <= 10_000);
  answer = () => Response.json({ detail: 'blocked' }, { status: 503 });
  assert.match((await search()).error!, /try another lookup/);
});

test('finding lookups hides fixed inputs, and answers are trimmed for the model', async () => {
  const r = await findLookups('travel') as { lookups: { lookup: string; input: Record<string, string> }[] };
  const f = r.lookups.find((x) => x.lookup === 'serpapi.google-flights')!;
  assert.deepEqual(Object.keys(f.input), ['departure_id', 'arrival_id']);
  assert.match((await findLookups('people') as { error: string }).error, /unknown topic/);
  const small = compact({ search_metadata: { id: 1 }, thumbnail: 'u', rows: Array.from({ length: 50 }, (_, i) => ({ i, text: 'x'.repeat(900) })) }) as { rows: { text: string }[] };
  assert.deepEqual(Object.keys(small), ['rows']);
  assert.equal(small.rows.length, 10);
  assert.equal(small.rows[0]!.text.length, 401);
});

process.on('exit', () => { globalThis.fetch = realFetch; });
