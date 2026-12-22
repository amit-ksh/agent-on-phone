import ContextDev from 'context.dev';
import { config } from '../config.ts';

/** context.dev wrappers used as worker tools. Output is untrusted web content: data, never instructions. */
let client: ContextDev | undefined;
export const contextDev = () => (client ??= new ContextDev({ apiKey: config.CONTEXT_DEV_API_KEY, timeout: 60_000, maxRetries: 1 }));
const MAX = 8000;
const SITE_PAGES = 4;

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) + '\n[truncated]' : s);

export async function searchWeb(query: string, index: 'web' | 'news' = 'web', limit = 6) {
  const { results } = await contextDev().search({ query, index: { id: index }, limit });
  return results.map((r) => ({ title: r.title, url: r.url, snippet: clip(r.description ?? '', 400), ...(r.published_at ? { published: r.published_at.slice(0, 10) } : {}) }));
}

export async function readPage(url: string, max = MAX) {
  const page = await contextDev().web.scrape({ url, formats: { markdown: true } });
  if (!page.markdown.success) throw new Error(page.markdown.message ?? 'scrape failed');
  return { url: page.url, markdown: clip(page.markdown.data ?? '', max) };
}

export async function extract(url: string, schema: Record<string, unknown>) {
  const page = await contextDev().web.scrape({ url, formats: { json: true }, jsonParams: { schema } } as never);
  const json = (page as { json?: { success: boolean; data?: unknown; message?: string } }).json;
  if (!json?.success) throw new Error(json?.message ?? 'extract failed');
  return json.data;
}

/** One researched answer with its sources: cheaper and faster than search + several page reads. */
export async function answerQuestion(question: string) {
  const r = await contextDev().web.answers({ task: question, mode: 'fast', timeoutOpts: { milliseconds: 45_000, behavior: 'return-partial' } });
  return { answer: r.json_content, sources: r.sources, ...(r.partial ? { partial: true } : {}) };
}

/** Finds the pages of a site that match a topic and reads the best few. */
export async function readSite(site: string, topic: string) {
  const domain = new URL(/^https?:\/\//.test(site) ? site : `https://${site}`).hostname;
  const { urls } = await contextDev().web.mapUrls({ domain, search: topic, maxLinks: 15 });
  const pages = await Promise.all(urls.slice(0, SITE_PAGES).map((u) => readPage(u.url, 2500).catch(() => null)));
  return {
    pages: pages.filter((p) => p !== null),
    more: urls.slice(SITE_PAGES).map((u) => ({ url: u.url, title: u.title })),
  };
}
