import { Composio } from '@composio/core';
import { config } from '../config.ts';

/**
 * Connected apps (Gmail, GitHub, Slack, Calendar, ...) through Composio.
 * Composio holds the OAuth tokens; we only keep its connection ids. The provider is swappable so tests run offline.
 */
export interface ToolMeta {
  slug: string;
  toolkit: string;
  name: string;
  description: string;
  tags: string[];
  input: { type?: string; properties?: Record<string, { type?: string; description?: string }>; required?: string[] };
}
export interface Connection { id: string; toolkit: string; status: string; created_at: string | null }
export interface ExecResult { successful: boolean; data: unknown; error: string | null; log_id?: string }

export interface AppsProvider {
  configured: boolean;
  getTool(slug: string): Promise<ToolMeta | null>;
  listTools(q: { toolkits: string[]; search?: string; limit?: number }): Promise<ToolMeta[]>;
  execute(userId: string, slug: string, args: Record<string, unknown>): Promise<ExecResult>;
  /** Hands a file to the provider and returns what a tool's `attachment` argument takes. */
  upload?(toolkit: string, slug: string, file: { name: string; mime: string; bytes: Uint8Array }): Promise<{ name: string; mimetype: string; s3key: string }>;
  connect(userId: string, toolkit: string): Promise<{ id: string; redirect_url: string | null }>;
  connections(userId: string): Promise<Connection[]>;
  disconnect(userId: string, connectionId: string): Promise<void>;
}

/** Composio user ids are namespaced so several environments can share one Composio project. */
const extUser = (userId: string) => `pah_${config.NODE_ENV}_${userId}`;

function toMeta(t: Record<string, unknown>): ToolMeta {
  const tk = t.toolkit as { slug?: string } | undefined;
  return {
    slug: String(t.slug),
    toolkit: String(tk?.slug ?? String(t.slug).split('_')[0]).toLowerCase(),
    name: String(t.name ?? t.slug),
    description: String(t.description ?? '').slice(0, 600),
    tags: Array.isArray(t.tags) ? (t.tags as string[]) : [],
    input: (t.inputParameters as ToolMeta['input']) ?? {},
  };
}

class ComposioApps implements AppsProvider {
  private client: Composio | null = null;
  private cache = new Map<string, { at: number; meta: ToolMeta | null }>();
  get configured() { return !!config.COMPOSIO_API_KEY; }

  private c() {
    if (!config.COMPOSIO_API_KEY) throw new Error('COMPOSIO_API_KEY is not set');
    return (this.client ??= new Composio({ apiKey: config.COMPOSIO_API_KEY }));
  }

  async getTool(slug: string) {
    const hit = this.cache.get(slug);
    if (hit && Date.now() - hit.at < 3600_000) return hit.meta;
    let meta: ToolMeta | null = null;
    try { meta = toMeta(await this.c().tools.getRawComposioToolBySlug(slug) as never); } catch { meta = null; }
    this.cache.set(slug, { at: Date.now(), meta });
    return meta;
  }

  async listTools(q: { toolkits: string[]; search?: string; limit?: number }) {
    if (!q.toolkits.length) return [];
    const params: Record<string, unknown> = { toolkits: q.toolkits, limit: q.limit ?? 20 };
    if (q.search) params.search = q.search;
    let list = (await this.c().tools.getRawComposioTools(params as never)) as unknown as Record<string, unknown>[];
    if (!list.length && q.search) list = (await this.c().tools.getRawComposioTools({ toolkits: q.toolkits, important: true, limit: 50 } as never)) as never;
    const metas = list.map(toMeta);
    for (const m of metas) this.cache.set(m.slug, { at: Date.now(), meta: m });
    if (!q.search) return metas;
    const words = q.search.toLowerCase().split(/\W+/).filter(Boolean);
    return metas
      .map((m) => ({ m, score: words.filter((w) => `${m.slug} ${m.name} ${m.description}`.toLowerCase().includes(w)).length }))
      .sort((a, b) => b.score - a.score)
      .slice(0, q.limit ?? 20)
      .map((x) => x.m);
  }

  async execute(userId: string, slug: string, args: Record<string, unknown>) {
    const r = await this.c().tools.execute(slug, { userId: extUser(userId), arguments: args, dangerouslySkipVersionCheck: true } as never, { signal: AbortSignal.timeout(60_000) } as never);
    return { successful: r.successful, data: r.data, error: r.error, log_id: r.logId };
  }

  async upload(toolkit: string, slug: string, f: { name: string; mime: string; bytes: Uint8Array }) {
    const r = await this.c().files.upload({ file: new File([new Uint8Array(f.bytes)], f.name, { type: f.mime }), toolSlug: slug, toolkitSlug: toolkit }, { signal: AbortSignal.timeout(60_000) } as never);
    return { name: f.name, mimetype: f.mime, s3key: r.s3key };
  }

  async connect(userId: string, toolkit: string) {
    const req = await this.c().toolkits.authorize(extUser(userId), toolkit);
    return { id: req.id, redirect_url: req.redirectUrl ?? null };
  }

  async connections(userId: string) {
    const r = await this.c().connectedAccounts.list({ userIds: [extUser(userId)] } as never);
    return (r.items as unknown as Record<string, unknown>[]).map((a) => ({
      id: String(a.id),
      toolkit: String((a.toolkit as { slug?: string } | undefined)?.slug ?? '').toLowerCase(),
      status: String(a.status ?? 'UNKNOWN'),
      created_at: (a.createdAt as string | undefined) ?? null,
    }));
  }

  async disconnect(userId: string, connectionId: string) {
    const mine = await this.connections(userId);
    if (!mine.some((c) => c.id === connectionId)) throw new Error('connection not found');
    await this.c().connectedAccounts.delete(connectionId);
  }
}

let provider: AppsProvider = new ComposioApps();
export const apps = () => provider;
/** Tests swap in a fake provider. */
export const setAppsProvider = (p: AppsProvider) => { provider = p; };

/** Toolkits shown on the Connect screen, grouped by what they help with. */
export const APP_CATALOGUE: { toolkit: string; name: string; group: 'Communication' | 'Calendar & meetings' | 'Docs & tasks' | 'Development' | 'Money (test mode)' }[] = [
  { toolkit: 'gmail', name: 'Gmail', group: 'Communication' },
  { toolkit: 'outlook', name: 'Outlook', group: 'Communication' },
  { toolkit: 'slack', name: 'Slack', group: 'Communication' },
  { toolkit: 'discordbot', name: 'Discord', group: 'Communication' },
  { toolkit: 'googlecalendar', name: 'Google Calendar', group: 'Calendar & meetings' },
  { toolkit: 'zoom', name: 'Zoom', group: 'Calendar & meetings' },
  { toolkit: 'calendly', name: 'Calendly', group: 'Calendar & meetings' },
  { toolkit: 'notion', name: 'Notion', group: 'Docs & tasks' },
  { toolkit: 'googledrive', name: 'Google Drive', group: 'Docs & tasks' },
  { toolkit: 'googlesheets', name: 'Google Sheets', group: 'Docs & tasks' },
  { toolkit: 'googledocs', name: 'Google Docs', group: 'Docs & tasks' },
  { toolkit: 'todoist', name: 'Todoist', group: 'Docs & tasks' },
  { toolkit: 'trello', name: 'Trello', group: 'Docs & tasks' },
  { toolkit: 'github', name: 'GitHub', group: 'Development' },
  { toolkit: 'linear', name: 'Linear', group: 'Development' },
  { toolkit: 'jira', name: 'Jira', group: 'Development' },
  { toolkit: 'sentry', name: 'Sentry', group: 'Development' },
  { toolkit: 'vercel', name: 'Vercel', group: 'Development' },
  { toolkit: 'stripe', name: 'Stripe', group: 'Money (test mode)' },
];

const NAMES: Record<string, string> = Object.fromEntries(APP_CATALOGUE.map((a) => [a.toolkit, a.name]));
export const appName = (toolkit: string) => NAMES[toolkit] ?? toolkit.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** Rejects arguments the tool doesn't declare and checks required ones, so a typo can't slip through to an approval. */
export function checkArguments(meta: ToolMeta, args: Record<string, unknown>): string | null {
  const props = meta.input.properties;
  if (props) {
    const unknown = Object.keys(args).filter((k) => !(k in props));
    if (unknown.length) return `unknown argument(s) for ${meta.slug}: ${unknown.join(', ')}`;
  }
  const missing = (meta.input.required ?? []).filter((k) => args[k] === undefined || args[k] === null || args[k] === '');
  if (missing.length) return `missing required argument(s) for ${meta.slug}: ${missing.join(', ')}`;
  return null;
}
