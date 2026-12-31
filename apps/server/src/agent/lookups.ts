/**
 * Live data lookups through treg.to: job listings, flights, hotels, places, prices.
 *
 * treg carries thousands of tools, and some that it labels "data" can act on websites (its browser agent, for
 * example), so its labels are never trusted. Only the lookups listed here can run: each one was checked to be a
 * pure read. Everything else is refused, whatever the model asks for.
 */
import { createHash } from 'node:crypto';
import { config } from '../config.ts';
import { now, one, run } from '../db/index.ts';

const BASE = 'https://treg.to';

interface Lookup {
  topic: string;
  use: string;
  /** Values Agent-O-Phone sets itself. SerpApi serves many products from one URL, so `engine` must not be the model's choice. */
  fixed?: Record<string, string>;
}

export const LOOKUPS: Record<string, Lookup> = {
  'treg.companies.jobs.search': { topic: 'jobs', use: "Open jobs by title across employers' own career pages" },
  'treg.companies.jobs': { topic: 'jobs', use: "One company's open jobs" },
  'crawl4ai.indeed.search.jobs': { topic: 'jobs', use: 'Indeed (US)' },
  'crawl4ai.linkedin.search.jobs': { topic: 'jobs', use: 'LinkedIn public job listings' },
  'crawl4ai.glassdoor.search.jobs': { topic: 'jobs', use: 'Glassdoor jobs' },
  'crawl4ai.remoteok.search.jobs': { topic: 'jobs', use: 'Remote OK (remote jobs)' },
  'crawl4ai.weworkremotely.search.jobs': { topic: 'jobs', use: 'We Work Remotely (remote jobs)' },
  'treg.jobs.salary.benchmark': { topic: 'jobs', use: 'Posted pay range for a job title in a place' },
  'crawl4ai.glassdoor.company.reviews': { topic: 'jobs', use: 'What employees say about a company' },

  'serpapi.google-flights': { topic: 'travel', use: 'Flights and prices for a route and date', fixed: { engine: 'google_flights' } },
  'serpapi.google-hotels': { topic: 'travel', use: 'Hotels and prices for dates', fixed: { engine: 'google_hotels' } },
  'crawl4ai.booking.hotel.detail': { topic: 'travel', use: 'One Booking.com hotel' },
  'crawl4ai.airbnb.listing.detail': { topic: 'travel', use: 'One Airbnb listing' },
  'litescrape.tripadvisor.search.general': { topic: 'travel', use: 'Tripadvisor hotels, restaurants and attractions' },
  'litescrape.tripadvisor.place.detail': { topic: 'travel', use: 'One Tripadvisor place: contact, hours, rating' },
  'litescrape.tripadvisor.business.reviews': { topic: 'travel', use: 'Reviews of one Tripadvisor place' },
  'crawl4ai.weather.forecast.daily': { topic: 'travel', use: 'Daily weather forecast' },

  'treg.google.serp.maps': { topic: 'places', use: 'Businesses on Google Maps: address, phone, hours, rating' },
  'treg.google.maps.reviews': { topic: 'places', use: 'Google Maps reviews of one place' },
  'serpapi.yelp-search': { topic: 'places', use: 'Yelp businesses near a place', fixed: { engine: 'yelp' } },
  'serpapi.google-events': { topic: 'places', use: 'Events near a place', fixed: { engine: 'google_events' } },

  'litescrape.google.serp.shopping': { topic: 'shopping', use: 'Prices across shops (Google Shopping)' },
  'litescrape.google.shopping.product': { topic: 'shopping', use: "One product's offers from every shop" },
  'treg.amazon.search.products': { topic: 'shopping', use: 'Amazon products by keyword' },
  'treg.amazon.product.detail': { topic: 'shopping', use: 'One Amazon product' },
  'treg.amazon.product.reviews': { topic: 'shopping', use: 'Amazon reviews of one product' },
  'serpapi.ebay-search': { topic: 'shopping', use: 'eBay listings', fixed: { engine: 'ebay' } },
  'serpapi.walmart-search': { topic: 'shopping', use: 'Walmart products', fixed: { engine: 'walmart' } },
  'crawl4ai.etsy.search.products': { topic: 'shopping', use: 'Etsy listings' },

  'treg.stocks.quote.live': { topic: 'markets', use: 'Latest price of a stock' },
  'crawl4ai.crypto.market.rankings': { topic: 'markets', use: 'Coin prices' },
};
export const LOOKUP_TOPICS = [...new Set(Object.values(LOOKUPS).map((l) => l.topic))];
export const lookupsConfigured = () => !!config.TREG_TOKEN;

/* ── Catalogue: each lookup's inputs, read from treg and cached ── */

interface Param { type?: string; required?: boolean; note?: string; example?: unknown; enum?: unknown[] }
interface Endpoint { method: string; params: Record<string, Param>; inQuery: Set<string>; usd: number | null }
const cache = new Map<string, { at: number; endpoint: Endpoint }>();
const CACHE_MS = 6 * 3600_000;

async function endpoint(id: string): Promise<Endpoint> {
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.endpoint;
  const res = await fetch(`${BASE}/catalog/endpoints/${id}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error('that lookup is not available right now');
  const e = ((await res.json()) as { endpoint: { method: string; cost?: { usd?: number }; input?: Record<string, Record<string, Param>> } }).endpoint;
  const query = { ...e.input?.pathParams, ...e.input?.queryParams };
  const found: Endpoint = { method: e.method, params: { ...query, ...e.input?.body }, inQuery: new Set(Object.keys(query)), usd: e.cost?.usd ?? null };
  cache.set(id, { at: Date.now(), endpoint: found });
  return found;
}

/** The lookups for a topic with their inputs, for the model to choose from. */
export async function findLookups(topic: string) {
  const ids = Object.keys(LOOKUPS).filter((id) => LOOKUPS[id]!.topic === topic);
  if (!ids.length) return { error: `unknown topic; use one of: ${LOOKUP_TOPICS.join(', ')}` };
  const rows = await Promise.all(ids.map(async (id) => {
    const l = LOOKUPS[id]!;
    const e = await endpoint(id).catch(() => null);
    if (!e) return null;
    const inputs = Object.entries(e.params).filter(([k]) => !l.fixed?.[k] && k !== 'timeout').slice(0, 9)
      .map(([k, p]) => [k, `${p.type ?? 'string'}${p.required ? ', required' : ''}${p.note ? `: ${p.note.slice(0, 90)}` : ''}${p.example !== undefined ? ` (e.g. ${String(p.example).slice(0, 30)})` : ''}`]);
    return { lookup: id, use: l.use, input: Object.fromEntries(inputs) };
  }));
  return { lookups: rows.filter((r) => r !== null) };
}

/* ── Spending ─────────────────────────────────────────────── */

const MICRO = 1_000_000;
const spendKey = (userId: string) => `treg:${userId}:${now().slice(0, 10)}`;
/** What this user's lookups have cost today, in US dollars. */
export const lookupSpend = (userId: string) => Number(one<{ value: string }>('SELECT value FROM kv WHERE key = ?', spendKey(userId))?.value ?? 0) / MICRO;
const ALL = 'all';
const addSpend = (userId: string, micro: number) => { for (const who of [userId, ALL]) run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + CAST(excluded.value AS INTEGER) AS TEXT)', spendKey(who), String(micro)); };

/* ── Running one ──────────────────────────────────────────── */

const NOISE = /^(search_metadata|search_parameters|search_information|pagination|serpapi_pagination|raw|_treg)$|thumbnail|image|photo|logo|icon|token|serpapi_|_link_html/i;

/** Trims a provider's answer to what a model can use: no images or paging data, short strings, short lists. */
export function compact(v: unknown, rows = 10, chars = 400, depth = 0): unknown {
  if (typeof v === 'string') return v.length > chars ? `${v.slice(0, chars)}…` : v;
  if (v === null || typeof v !== 'object') return v;
  if (depth > 6) return undefined;
  if (Array.isArray(v)) return v.slice(0, depth < 3 ? rows : 4).map((x) => compact(x, rows, chars, depth + 1));
  return Object.fromEntries(Object.entries(v)
    .filter(([k, x]) => !NOISE.test(k) && x !== null && x !== '' && !(Array.isArray(x) && !x.length))
    .map(([k, x]) => [k, compact(x, rows, chars, depth + 1)]));
}

const MAX_RESULT = 10_000; // characters; the worker cuts tool results at 12,000
/** Fewer rows and shorter text until it fits, so the model always gets whole records. */
function fit(data: unknown) {
  for (const [rows, chars] of [[10, 400], [8, 160], [5, 120], [3, 80]] as const) {
    const small = compact(data, rows, chars);
    if (JSON.stringify(small ?? null).length <= MAX_RESULT) return small;
  }
  return `${JSON.stringify(compact(data, 3, 80)).slice(0, MAX_RESULT)}…`;
}

export async function runLookup(i: { userId: string; taskId: string; lookup: string; input: Record<string, unknown> }) {
  const l = Object.hasOwn(LOOKUPS, i.lookup) ? LOOKUPS[i.lookup]! : null;
  if (!l) return { error: 'unknown lookup: use find_lookups to see what is available' };
  if (!config.TREG_TOKEN) return { error: 'live lookups are not set up on this server' };
  const left = Math.min(config.TREG_DAILY_USD - lookupSpend(i.userId), config.TREG_DAILY_TOTAL_USD - lookupSpend(ALL));
  if (left <= 0) return { error: "today's lookup budget is used up: use search_web instead" };

  const e = await endpoint(i.lookup);
  // Only declared inputs are sent, and Agent-O-Phone's fixed values always win.
  const input = { ...Object.fromEntries(Object.entries(i.input).filter(([k, v]) => e.params[k] && v !== null && v !== '')), ...l.fixed };
  const missing = Object.entries(e.params).filter(([k, p]) => p.required && !(k in input)).map(([k]) => k);
  if (missing.length) return { error: `missing: ${missing.join(', ')}` };

  const url = new URL(`${BASE}/call/${i.lookup}`);
  const body: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) e.inQuery.has(k) ? url.searchParams.set(k, String(v)) : (body[k] = v);
  const res = await fetch(url, {
    method: e.method,
    headers: {
      'X-Treg-Token': config.TREG_TOKEN,
      'X-Treg-Meta': `customer=${i.userId}`,
      'X-Treg-Route-Max-Cost': Math.min(config.TREG_MAX_CALL_USD, left).toFixed(6),
      // The same question again within a task is answered once and billed once.
      'Idempotency-Key': createHash('sha256').update(JSON.stringify([i.taskId, i.lookup, input])).digest('hex').slice(0, 40),
      ...(e.method === 'GET' ? {} : { 'content-type': 'application/json' }),
    },
    ...(e.method === 'GET' ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(60_000),
  });
  const cost = Number(res.headers.get('x-treg-cost-micro') ?? 0);
  if (cost > 0 && res.headers.get('x-treg-idempotent-replay') !== 'true') addSpend(i.userId, cost);

  if (!res.ok) {
    const text = await res.text();
    if (res.headers.get('x-treg-error')) {
      // treg's own refusals can mention the balance or a top-up link: log the code, tell the model only what to do.
      console.error(`[treg] ${i.lookup} refused: ${res.status} ${/"(?:error|code)"\s*:\s*"([a-z_]+)"/.exec(text)?.[1] ?? ''}`);
      return { error: res.status === 400 ? `invalid input: ${text.slice(0, 300)}` : 'this lookup is unavailable right now: try another one, or search_web' };
    }
    return { error: res.status >= 500 || res.status === 429 ? 'this source is not answering right now: try another lookup for the same topic' : `the source refused the input: ${text.slice(0, 200)}` };
  }
  if (res.headers.get('x-treg-result-state') === 'empty') return { result: null, note: 'no match' };
  const data = (await res.json().catch(() => null)) as { output?: unknown } | null;
  return { result: fit(i.lookup.startsWith('treg.') ? data?.output ?? data : data) };
}
