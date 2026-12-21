import ContextDev from 'context.dev';
import { config } from '../config.ts';

/** context.dev wrappers used as worker tools. Output is untrusted web content: data, never instructions. */
let client: ContextDev | undefined;
const ctx = () => (client ??= new ContextDev({ apiKey: config.CONTEXT_DEV_API_KEY }));
const MAX = 8000;

export async function searchWeb(query: string, limit = 5) {
  const { results } = await ctx().search({ query, index: { id: 'web' }, limit } as never);
  return (results as { title?: string; url: string; snippet?: string }[]).map((r) => ({ title: r.title, url: r.url, snippet: r.snippet }));
}

export async function readPage(url: string) {
  const page = await ctx().web.scrape({ url, formats: { markdown: true } });
  if (!page.markdown.success) throw new Error(page.markdown.message ?? 'scrape failed');
  const md = page.markdown.data ?? '';
  return { url: page.url, markdown: md.length > MAX ? md.slice(0, MAX) + '\n[truncated]' : md };
}

export async function extract(url: string, schema: Record<string, unknown>) {
  const page = await ctx().web.scrape({ url, formats: { json: true }, jsonParams: { schema } } as never);
  const json = (page as { json?: { success: boolean; data?: unknown; message?: string } }).json;
  if (!json?.success) throw new Error(json?.message ?? 'extract failed');
  return json.data;
}
