import { config } from './config.ts';

/**
 * The outside services, all through Fly's Sprites connectors. Fly holds the keys and adds them on the way out; this
 * code only knows addresses. Each service is used if its connector is there and left out if it isn't, and one that is
 * added later is picked up by itself.
 */
export type Name = 'deepgram' | 'openrouter' | 'fireworks' | 'agent-o-phone' | 'box' | 'pinecone' | 'tigris' | 'agentmail' | 'sentry';
interface Raw { provider: string; display_name?: string; gateway_base_url?: string; usage_snippet?: string; upstream_host?: string }
export interface Connector { name: Name; url: string; snippet: string }

const NAMES: Name[] = ['deepgram', 'openrouter', 'fireworks', 'agent-o-phone', 'box', 'pinecone', 'tigris', 'agentmail', 'sentry'];
const nameOf = (c: Raw): Name | undefined => (c.provider === 'custom_api'
  ? (/agent.?o.?phone/i.test(c.display_name ?? '') ? 'agent-o-phone' : undefined)
  : NAMES.find((n) => n === c.provider));

const FRESH_MS = 60_000;
let known: { at: number; list: Promise<Map<Name, Connector>> } | undefined;
export function connectors(fresh = false): Promise<Map<Name, Connector>> {
  if (known && !fresh && Date.now() - known.at < FRESH_MS) return known.list;
  const before = known?.list;
  const list = fetch(`${config.gateway}/list`, { signal: AbortSignal.timeout(10_000) }).then(async (r) => {
    if (!r.ok) throw new Error(`the connector gateway answered ${r.status}`);
    const { connections = [] } = await r.json() as { connections?: Raw[] };
    return new Map(connections.flatMap((c) => { const name = nameOf(c); return name && c.gateway_base_url ? [[name, { name, url: c.gateway_base_url.replace(/\/$/, ''), snippet: c.usage_snippet ?? '' }] as const] : []; }));
  }).catch((e: Error) => { console.error(`[connectors] ${e.message}`); known = undefined; return before ?? new Map<Name, Connector>(); });
  known = { at: Date.now(), list };
  return list;
}
export const has = async (name: Name) => (await connectors()).has(name);

export class ServiceError extends Error {
  status: number;
  constructor(name: Name, status: number, text: string) { super(`${name} answered ${status}: ${text.slice(0, 300)}`); this.status = status; }
}

/** Asking these again does no harm, so a short hiccup is tried once more. Never Agent-O-Phone or mail: that could ask or send twice. */
const HARMLESS: Name[] = ['deepgram', 'fireworks', 'openrouter', 'pinecone'];
/** One request through a connector. `okay` lists other answers that aren't an error, such as "already there". */
export async function ask(name: Name, path: string, init: RequestInit & { json?: unknown; okay?: number[]; timeoutMs?: number } = {}): Promise<Response> {
  const c = (await connectors()).get(name);
  if (!c) throw new ServiceError(name, 0, 'not connected');
  const { json, okay = [], timeoutMs = 60_000, ...rest } = init;
  const go = () => fetch(c.url + path, {
    ...rest, method: rest.method ?? (json === undefined ? 'GET' : 'POST'),
    headers: { ...(json === undefined ? {} : { 'content-type': 'application/json' }), ...rest.headers },
    ...(json === undefined ? {} : { body: JSON.stringify(json) }), signal: AbortSignal.timeout(timeoutMs),
  });
  let r = await go().catch((e: Error) => { if (!HARMLESS.includes(name) || e.name === 'TimeoutError') throw e; return undefined; });
  if (!r || (r.status >= 502 && HARMLESS.includes(name))) { await new Promise((x) => setTimeout(x, 700)); r = await go(); }
  if (!r.ok && !okay.includes(r.status)) throw new ServiceError(name, r.status, await r.text());
  return r;
}
