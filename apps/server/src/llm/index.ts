/**
 * The only way the server talks to a language model.
 *
 * Two tiers: `fast` (voice turns, intent, short JSON) and `smart` (the background agent). Each tier is a
 * route "provider:model", so tiers can even use different providers. Examples (.env):
 *   LLM_FAST=openai:Qwen/Qwen3-30B-A3B-Instruct-2507      (any OpenAI-compatible endpoint: LLM_BASE_URL, LLM_API_KEY)
 *   LLM_SMART=anthropic:claude-opus-5-5                   (ANTHROPIC_API_KEY or `ant auth login`)
 *   LLM_SMART=bedrock:anthropic.claude-opus-5-5           (Claude on Amazon Bedrock; IAM role, AWS_REGION)
 *   LLM_FAST=groq:llama-3.3-70b-versatile                 (any other name = OpenAI-compatible: LLM_GROQ_BASE_URL, LLM_GROQ_API_KEY)
 *   LLM_FALLBACK=anthropic:claude-opus-5-5                (used once if the primary fails or times out)
 */
import Anthropic from '@anthropic-ai/sdk';
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import { config } from '../config.ts';
import { anthropicProvider } from './providers/anthropic.ts';
import { mockProvider } from './providers/mock.ts';
import { openAiCompatible } from './providers/openai-compatible.ts';
import { Saying } from './saying.ts';
import type { ChatOptions, ChatResult, Effort, LlmProvider, Msg } from './types.ts';
import { LlmError } from './types.ts';

export type { ChatResult, Msg, ToolCall, ToolDef } from './types.ts';
export { LlmError } from './types.ts';

export type Tier = 'fast' | 'smart';
export interface Route { provider: string; model: string }

const DEFAULT_MODELS: Record<string, Record<Tier, string>> = {
  openai: { fast: 'Qwen/Qwen3-30B-A3B-Instruct-2507', smart: 'Qwen/Qwen3.8-27B' },
  anthropic: { fast: 'claude-opus-5-5', smart: 'claude-opus-5-5' },
  bedrock: { fast: 'anthropic.claude-opus-5-5', smart: 'anthropic.claude-opus-5-5' },
  mock: { fast: 'mock', smart: 'mock' },
};

export function parseRoute(s: string | undefined): Route | undefined {
  if (!s) return undefined;
  const i = s.indexOf(':');
  if (i <= 0 || i === s.length - 1) throw new Error(`LLM route "${s}" must look like provider:model`);
  return { provider: s.slice(0, i).trim().toLowerCase(), model: s.slice(i + 1).trim() };
}

function defaultRoute(tier: Tier): Route {
  const provider = config.LLM_PROVIDER.toLowerCase();
  const legacy = tier === 'fast' ? config.LLM_FAST_MODEL : config.LLM_SMART_MODEL;
  const model = legacy ?? DEFAULT_MODELS[provider]?.[tier];
  if (!model) throw new Error(`Set LLM_${tier.toUpperCase()}=${provider}:<model>`);
  return { provider, model };
}

export const routes = (): Record<Tier, Route> & { fallback?: Route } => ({
  fast: parseRoute(config.LLM_FAST) ?? defaultRoute('fast'),
  smart: parseRoute(config.LLM_SMART) ?? defaultRoute('smart'),
  fallback: parseRoute(config.LLM_FALLBACK),
});

/* ── Provider registry (built lazily, one client per provider) ── */
const registry = new Map<string, LlmProvider>();

function build(name: string): LlmProvider {
  switch (name) {
    case 'openai': case 'openai-compatible': case 'nebius':
      return openAiCompatible({ name, baseURL: config.LLM_BASE_URL, apiKey: config.LLM_API_KEY, extraBody: config.LLM_EXTRA_BODY });
    case 'anthropic':
      // The zero-arg client resolves ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile.
      return anthropicProvider({ name, messages: new Anthropic({ maxRetries: 2 }).beta.messages, serverFallbacks: config.LLM_SERVER_FALLBACKS === 'on' });
    case 'bedrock':
      // Server-side fallbacks aren't offered on Bedrock.
      return anthropicProvider({ name, messages: new AnthropicBedrockMantle({ awsRegion: config.AWS_REGION, maxRetries: 2 }).beta.messages as unknown as Anthropic['beta']['messages'], serverFallbacks: false });
    case 'mock':
      return mockProvider();
    default: {
      // Any other name is an OpenAI-compatible endpoint configured by LLM_<NAME>_BASE_URL / LLM_<NAME>_API_KEY.
      const key = name.toUpperCase().replace(/[^A-Z0-9]/g, '_');
      const baseURL = process.env[`LLM_${key}_BASE_URL`];
      if (!baseURL) throw new Error(`Unknown LLM provider "${name}": set LLM_${key}_BASE_URL (and LLM_${key}_API_KEY)`);
      return openAiCompatible({ name, baseURL, apiKey: process.env[`LLM_${key}_API_KEY`] });
    }
  }
}

export function provider(name: string): LlmProvider {
  let p = registry.get(name);
  if (!p) { p = build(name); registry.set(name, p); }
  return p;
}
/** Tests and plugins can register their own provider under a name. */
export function registerProvider(p: LlmProvider) { registry.set(p.name, p); }

const tierDefaults = (tier: Tier): Pick<ChatOptions, 'effort' | 'timeoutMs'> => {
  const effort = (tier === 'fast' ? config.LLM_EFFORT_FAST : config.LLM_EFFORT_SMART) || undefined;
  return { effort: effort as Effort | undefined, timeoutMs: tier === 'fast' ? config.LLM_TIMEOUT_FAST_MS : config.LLM_TIMEOUT_SMART_MS };
};

/** Runs on the tier's route; on a retryable failure, tries the fallback route once. */
async function withFallback<T>(tier: Tier, run: (p: LlmProvider, model: string) => Promise<T>): Promise<T> {
  const r = routes();
  try {
    return await run(provider(r[tier].provider), r[tier].model);
  } catch (e) {
    const retryable = !(e instanceof LlmError) || e.retryable;
    if (!r.fallback || !retryable || (r.fallback.provider === r[tier].provider && r.fallback.model === r[tier].model)) throw e;
    console.warn(`[llm] ${tier} via ${r[tier].provider} failed (${(e as Error).message}); trying ${r.fallback.provider}:${r.fallback.model}`);
    return run(provider(r.fallback.provider), r.fallback.model);
  }
}

export async function chat(tier: Tier, messages: Msg[], opts: Omit<ChatOptions, 'effort' | 'timeoutMs'> & Partial<Pick<ChatOptions, 'effort' | 'timeoutMs'>> = {}): Promise<ChatResult> {
  return withFallback(tier, (p, model) => p.chat(model, messages, { ...tierDefaults(tier), ...opts }));
}

/**
 * Someone is waiting on the phone. Now and then a provider takes seconds to begin, so the same request is sent once more
 * after `afterMs` without a word, and whichever begins first is used; the other is stopped.
 */
async function* firstToStart(open: (signal: AbortSignal) => AsyncIterable<string>, afterMs: number, signal?: AbortSignal): AsyncGenerator<string> {
  const runs = [] as { it: AsyncIterator<string>; stop: AbortController; first: Promise<{ run: number; r: IteratorResult<string> } | { run: number; e: unknown }> }[];
  const go = () => {
    const stop = new AbortController(), run = runs.length;
    const it = open(signal ? AbortSignal.any([signal, stop.signal]) : stop.signal)[Symbol.asyncIterator]();
    runs.push({ it, stop, first: it.next().then((r) => ({ run, r }), (e: unknown) => ({ run, e })) });
  };
  go();
  let timer: NodeJS.Timeout | undefined;
  const slow = new Promise<null>((r) => { timer = setTimeout(() => r(null), afterMs); });
  let won = await Promise.race([runs[0]!.first, slow]);
  clearTimeout(timer);
  if (!won) {
    go();
    won = await Promise.race(runs.map((x) => x.first));
    if ('e' in won) won = await runs[1 - won.run]!.first; // one failed: the other may still answer
  }
  runs.forEach((x, i) => { if (i !== won.run) x.stop.abort(); });
  if ('e' in won) throw won.e;
  const { it, stop } = runs[won.run]!;
  try { for (let r = won.r; !r.done; r = await it.next()) yield r.value; } finally { stop.abort(); }
}

/** Streams text. Falls back only if the primary fails before the first token. */
export async function* streamText(tier: Tier, messages: Msg[], maxTokens = 300, { secondTryMs, ...more }: Pick<ChatOptions, 'json' | 'temperature' | 'signal'> & { secondTryMs?: number } = {}): AsyncGenerator<string> {
  const r = routes();
  const opts = { ...tierDefaults(tier), maxTokens, ...more };
  let started = false;
  try {
    const ask = (signal = more.signal) => provider(r[tier].provider).stream(r[tier].model, messages, { ...opts, signal });
    for await (const t of secondTryMs ? firstToStart(ask, secondTryMs, more.signal) : ask()) { started = true; yield t; }
  } catch (e) {
    if (started || !r.fallback || (e instanceof LlmError && !e.retryable)) throw e;
    for await (const t of provider(r.fallback.provider).stream(r.fallback.model, messages, opts)) yield t;
  }
}

/** Asks for one JSON object and parses it, tolerating code fences or text around it. */
export async function chatJson<T>(tier: Tier, messages: Msg[], maxTokens = 800, opts: { timeoutMs?: number } = {}): Promise<T> {
  const res = await chat(tier, messages, { json: true, maxTokens, temperature: 0.1, ...opts });
  if (res.stop === 'refusal') throw new LlmError('The model declined this request', res.provider, false);
  return parseJsonObject<T>(res.text);
}

/** A usual first word comes within half a second. */
const SECOND_TRY_MS = 900;
/**
 * One JSON object, like `chatJson`, but the sentences of its "say" are handed over as soon as each is written. `may` is
 * asked once, with the fields written before it, whether they can be said yet; otherwise nothing is handed over.
 */
export async function chatJsonSaying<T>(tier: Tier, messages: Msg[], maxTokens: number, o: { may: (before: Record<string, unknown>) => boolean; say: (sentence: string) => void; said?: (whole: string) => void; signal?: AbortSignal }): Promise<T> {
  const s = new Saying('say');
  let may: boolean | undefined, told = false;
  try {
    for await (const t of streamText(tier, messages, maxTokens, { json: true, temperature: 0.1, signal: o.signal, secondTryMs: SECOND_TRY_MS })) {
      const parts = s.push(t);
      if (s.started) may ??= o.may(s.before());
      if (may && !o.signal?.aborted) for (const p of parts) { told = true; o.say(p); }
      if (may && told && s.complete) { may = false; o.said?.(s.whole); }
    }
    return parseJsonObject<T>(s.all);
  } catch (e) {
    // Nothing usable came: ask once more the ordinary way, unless something was already said.
    if (told || o.signal?.aborted) throw e;
    return chatJson<T>(tier, messages, maxTokens);
  }
}

export function parseJsonObject<T>(text: string): T {
  const t = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  try { return JSON.parse(t) as T; } catch { /* fall through */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1)) as T;
  throw new SyntaxError('No JSON object in model reply');
}

/** For logs and the health endpoint: which provider and model each tier uses. Never includes keys. */
export const describeLlm = () => { const r = routes(); return { fast: `${r.fast.provider}:${r.fast.model}`, smart: `${r.smart.provider}:${r.smart.model}`, fallback: r.fallback ? `${r.fallback.provider}:${r.fallback.model}` : null }; };

