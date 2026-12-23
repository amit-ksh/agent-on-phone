/**
 * The real data source: the kerr server's dashboard API (/api, proxied by Vite in development).
 * Billing stays on mock data until billing is built.
 */
import type { ActivityEvent, Agent, AppInfo, Approval, Goal, GoalDetail, Me, PhoneStep, Stats, StoredFile, Task, TaskStatus } from './types.ts';
import type { DataSource, LiveEvent } from './source.ts';
import { mockSource } from './mock.ts';

const OFFLINE = "Can't reach kerr right now. Check your connection, or that the server is running.";

async function api<T>(path: string, init: { method?: string; json?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? (init.json !== undefined ? 'POST' : 'GET'),
    headers: { ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  }).catch(() => { throw new Error(OFFLINE); });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { throw new Error(OFFLINE); } // an error page from a proxy, not kerr
  if (!res.ok && !body) throw new Error(res.status === 401 ? 'You are signed out. Sign in again.' : OFFLINE);
  if (!res.ok) throw Object.assign(new Error(body?.error?.message ?? body?.error ?? res.statusText), { code: body?.code as string | undefined });
  return body as T;
}

/* ── Server shapes ── */
interface ServerUser { name: string; assistant_name: string; email: string | null; phone: string | null; phone_verified_at: string | null; safety_preset: Me['preset']; paused_until: string | null; sms_only: number; always_call: number; quiet_hours_json?: string | null; language?: string; language_auto?: number; languages?: Me['languages']; assistant_number?: string; message_channel?: 'whatsapp' | 'sms' }
interface ServerApproval {
  approval_id: string; status: Approval['status']; summary: string; tier: Approval['tier']; risk_reasons: string[]; agent: string;
  action: { type: string; payload: Record<string, any> }; edited_payload: Record<string, any> | null; action_hash: string;
  confirmed_via: string[]; execution: { status: string; error?: string; via?: string } | null; expires_at: string; created_at: string;
}
interface ServerTask { id: string; prompt: string; status: string; source: string; steps: string[]; reply: string | null; created_at: string }
interface ServerApps { configured: boolean; catalogue: Array<{ toolkit: string; name: string; group: string }>; connected: Array<{ id: string; toolkit: string; status: string }> }

const toMe = (u: ServerUser): Me => ({
  name: u.name, assistantName: u.assistant_name, email: u.email ?? '', phone: u.phone ?? '', phoneVerified: !!u.phone_verified_at, assistantNumber: u.assistant_number ?? '',
  reachVia: u.message_channel ?? 'whatsapp', preset: u.safety_preset, pausedUntil: u.paused_until ?? undefined, calls: u.sms_only ? 'never' : u.always_call ? 'always' : 'smart', receipts: true,
  language: u.language_auto === 0 ? u.language ?? 'en' : 'auto', languageNow: u.language ?? 'en', languages: u.languages ?? [],
  quietHours: u.quiet_hours_json ? JSON.parse(u.quiet_hours_json) as Me['quietHours'] : undefined,
});

interface ServerFile { id: string; name: string; size: number; source: StoredFile['source']; created_at: string }
const toFile = ({ created_at, ...f }: ServerFile): StoredFile => ({ ...f, createdAt: created_at });

const APP_NAMES: Record<string, string> = { gmail: 'Gmail', outlook: 'Outlook', slack: 'Slack', github: 'GitHub', googlecalendar: 'Google Calendar', notion: 'Notion', linear: 'Linear' };
const appName = (slug: string) => APP_NAMES[slug] ?? slug.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const label = (key: string) => { const t = key.replace(/_/g, ' '); return t[0]!.toUpperCase() + t.slice(1); };
const editable = (o: Record<string, unknown>) => Object.entries(o)
  .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
  .map(([key, v]) => ({ key, label: label(key), value: String(v), long: String(v).length > 80 || /body|text|content|description/.test(key) }));

function toApproval(a: ServerApproval): Approval {
  const p = a.edited_payload ?? a.action.payload;
  const base = { id: a.approval_id, summary: a.summary, tier: a.tier, status: a.status, agent: a.agent, hash: a.action_hash, reasons: a.risk_reasons, via: a.confirmed_via, createdAt: a.created_at, expiresAt: a.expires_at };
  const ex = a.execution;
  const result = !ex || ex.status === 'running' ? undefined
    : ex.status === 'failed' ? { ok: false, text: `${ex.error ?? 'Failed'} (not retried)` }
    : { ok: true, text: ex.via ? `Sent from your ${appName(ex.via)}` : 'Done' };
  if (a.action.type === 'send_email') {
    return { ...base, app: { slug: 'gmail', name: 'Email' }, tool: 'send_email', fields: [['To', (p.to ?? []).join(', ')], ['Subject', p.subject ?? ''], ...(p.attachments ? [['Attached', p.attachments.map((f: { name: string }) => f.name).join(', ')] as [string, string]] : [])], body: p.body, editable: editable({ to: (p.to ?? []).join(', '), subject: p.subject ?? '', body: p.body ?? '' }), result };
  }
  if (a.action.type === 'submit_form') {
    const fields = p.fields as Array<{ key: string; label: string; type: string; value: string; file?: object }>;
    const done = ex?.status === 'unconfirmed' ? { ok: true, text: "Sent, but the site didn't confirm it" } : result;
    return { ...base, app: { slug: 'form', name: 'Website form' }, tool: p.url, fields: [['Site', p.site], ['Form', p.title], ...fields.map((f): [string, string] => [f.label, f.value]), ['Button', p.button]], editable: fields.filter((f) => !f.file).map((f) => ({ key: f.key, label: f.label, value: f.value, long: f.type === 'long_text' })), result: done };
  }
  if (a.action.type === 'phone_call') {
    const calling = ex?.status === 'calling' || ex?.status === 'reporting';
    return { ...base, app: { slug: 'phone', name: 'Phone call' }, tool: 'phone_call', fields: [['Call', `${p.name}, ${p.to}`], ['May share', (p.may_share ?? []).join('; ') || 'Only your name']], body: p.goal, editable: editable({ name: p.name, goal: p.goal }), result: calling ? undefined : ex?.status === 'failed' ? { ok: false, text: ex.error ?? 'Failed' } : result };
  }
  if (a.action.type === 'tool_call') {
    return { ...base, app: { slug: p.toolkit, name: appName(p.toolkit) }, tool: p.tool, fields: [['App', appName(p.toolkit)], ['Tool', p.tool]], args: p.arguments, editable: editable(p.arguments ?? {}), result };
  }
  return { ...base, tool: a.action.type, fields: [], args: p, editable: editable(p), result };
}

const SOURCES: Record<string, Task['source']> = { dashboard: 'web', voice: 'call', sms: 'sms', whatsapp: 'whatsapp', email: 'email' };
const toTask = (t: ServerTask): Task => ({
  id: t.id, prompt: t.prompt, status: t.status as TaskStatus, source: SOURCES[t.source] ?? 'agent', steps: t.steps, reply: t.reply ?? undefined, createdAt: t.created_at,
});

let connectionIds: Record<string, string> = {};
/** Proof that the phone code was entered. Kept only in this tab's memory: reloading the page locks approving again. */
let unlockToken: string | null = null;

export const httpSource: DataSource = {
  kind: 'http',
  subscribe(listener) {
    // Any server event means something changed; the hooks refetch what's on screen.
    const es = new EventSource('/api/events');
    es.onmessage = (m) => {
      const e = JSON.parse(m.data) as { type: string };
      const scope: Extract<LiveEvent, { type: 'refresh' }>['scope'] = e.type.startsWith('approval') ? 'approvals' : e.type.startsWith('task') ? 'tasks' : e.type.startsWith('call') ? 'approvals' : 'all';
      listener({ type: 'refresh', scope });
    };
    return () => es.close();
  },
  me: async () => toMe(await api<ServerUser>('/me')),
  async updateMe(patch) {
    const body: Record<string, unknown> = {};
    if (patch.name !== undefined) body.name = patch.name;
    if (patch.assistantName !== undefined) body.assistant_name = patch.assistantName;
    if (patch.email !== undefined) body.email = patch.email;
    if (patch.language !== undefined) body.language = patch.language;
    if ('quietHours' in patch) Object.assign(body, { quiet_hours: patch.quietHours ?? null, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
    if (patch.preset !== undefined) body.safety_preset = patch.preset;
    if (patch.calls !== undefined) Object.assign(body, { sms_only: patch.calls === 'never', always_call: patch.calls === 'always' });
    if ('pausedUntil' in patch) body.paused_minutes = patch.pausedUntil ? Math.max(1, Math.round((Date.parse(patch.pausedUntil) - Date.now()) / 60_000)) : 0;
    await api('/me', { method: 'PATCH', json: body });
    return toMe(await api<ServerUser>('/me'));
  },
  startPhoneChange: (phone, via) => api<PhoneStep>('/me/phone', { json: { phone, via } }),
  async confirmPhoneChange(code) {
    const r = await api<{ done: boolean } & PhoneStep>('/me/phone/confirm', { json: { code } });
    return r.done ? 'done' : { step: r.step, ending: r.ending };
  },
  files: async () => (await api<ServerFile[]>('/files')).map(toFile),
  async addFile(file) {
    const url = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error("That file couldn't be read.")); r.readAsDataURL(file); });
    return toFile(await api<ServerFile>('/files', { json: { name: file.name, type: file.type, data: url.slice(url.indexOf(',') + 1) } }));
  },
  deleteFile: async (id) => { await api(`/files/${id}`, { method: 'DELETE' }); },
  stats: () => api<Stats>('/stats'),
  async approvals(filter) {
    let list = (await api<ServerApproval[]>(`/approvals?status=${filter?.status ?? 'all'}`)).map(toApproval);
    if (filter?.tier) list = list.filter((a) => a.tier === filter.tier);
    if (filter?.q) { const q = filter.q.toLowerCase(); list = list.filter((a) => `${a.summary} ${a.agent} ${a.app?.name ?? ''}`.toLowerCase().includes(q)); }
    return list;
  },
  callMe: async (id) => { await api(`/approvals/${id}/call`, { json: {} }); },
  ringMe: async (purpose) => { await api(purpose === 'test' ? '/test-call' : '/call-me', { json: {} }); },
  cancelApproval: async (id) => { await api(`/approvals/${id}/cancel`, { json: {} }); },
  async approve(id, hash) {
    if (!unlockToken) return 'code_needed';
    try {
      await api(`/approvals/${id}/approve`, { json: { hash }, headers: { 'x-approval-unlock': unlockToken } });
      return 'approved';
    } catch (e) {
      if ((e as { code?: string }).code !== 'unlock_required') throw e;
      unlockToken = null;
      return 'code_needed';
    }
  },
  sendUnlockCode: async () => { await api('/approvals/unlock/code', { json: {} }); },
  unlock: async (code) => { unlockToken = (await api<{ token: string }>('/approvals/unlock', { json: { code } })).token; },
  editApproval: async (id, hash, fields) => { await api(`/approvals/${id}/edit`, { json: { hash, fields } }); },
  tasks: async () => (await api<ServerTask[]>('/tasks')).map(toTask),
  async createTask(prompt) {
    const r = await api<{ task_id: string }>('/tasks', { json: { prompt } });
    return { id: r.task_id, prompt, status: 'queued', source: 'web', steps: [], createdAt: new Date().toISOString() };
  },
  activity: (cursor, kind) => api<{ items: ActivityEvent[]; next?: string }>(`/activity?${new URLSearchParams({ ...(cursor ? { cursor } : {}), ...(kind ? { kind } : {}) })}`),
  async apps() {
    const r = await api<ServerApps>('/apps?fresh=1');
    connectionIds = Object.fromEntries(r.connected.map((c) => [c.toolkit, c.id]));
    return r.catalogue.map((a): AppInfo => ({ slug: a.toolkit, name: a.name, group: a.group, connected: a.toolkit in connectionIds }));
  },
  async connectApp(slug, via) {
    if (via === 'browser') {
      const r = await api<{ redirect_url: string | null }>('/apps/connect', { json: { toolkit: slug, via: 'browser' } });
      if (r.redirect_url) window.open(r.redirect_url, '_blank', 'noopener');
      return { url: r.redirect_url ?? undefined };
    }
    await api('/apps/connect', { json: { toolkit: slug, via: 'message' } });
    return {};
  },
  async disconnectApp(slug) {
    const id = connectionIds[slug];
    if (!id) throw new Error('That app is not connected');
    await api(`/apps/${id}/disconnect`, { json: {} });
  },
  async agents() {
    const rows = await api<Array<{ id: string; name: string; status: string; first_request_at: string | null; key_prefix: string | null }>>('/agents');
    return rows.filter((r) => r.status === 'active').map((r): Agent => ({
      id: r.id, name: r.name, kind: 'mcp', keyPrefix: r.key_prefix ?? '', lastUsed: r.first_request_at ?? undefined, approvals7d: 0, allowedApps: 'all', maxAutoTier: 'low', paused: false,
    }));
  },
  async createAgent(name, kind) {
    const r = await api<{ agentId: string; key: string }>('/agents', { json: { name } });
    return { key: r.key, agent: { id: r.agentId, name, kind, keyPrefix: r.key.slice(0, 13), approvals7d: 0, allowedApps: 'all', maxAutoTier: 'low', paused: false } };
  },
  updateAgent: async () => { throw new Error('Pausing a single agent is coming soon. Revoke its key to stop it now.'); },
  revokeAgent: async (id) => { await api(`/agents/${id}/revoke`, { json: {} }); },
  async goals() {
    const rows = await api<Array<Omit<Goal, 'nextRunAt' | 'lastRunAt' | 'createdAt' | 'eachRun'> & { next_run_at: string | null; last_run_at: string | null; created_at: string; each_run: string }>>('/goals');
    return rows.map(({ next_run_at, last_run_at, created_at, each_run, ...g }) => ({ ...g, nextRunAt: next_run_at ?? undefined, lastRunAt: last_run_at ?? undefined, createdAt: created_at, eachRun: each_run }));
  },
  async goal(id) {
    const r = await api<{ request: string; stop_when: string | null; answers: GoalDetail['answers']; notes: string[]; runs: Array<{ id: string; status: string; created_at: string; result: string | null }>; approvals: ServerApproval[] }>(`/goals/${id}`);
    return { stopWhen: r.stop_when ?? undefined, answers: r.answers, notes: r.notes, approvals: r.approvals.map(toApproval), runs: r.runs.map((x) => ({ id: x.id, status: x.status as TaskStatus, at: x.created_at, result: x.result ?? undefined })) };
  },
  createGoal: (request) => api<{ id: string }>('/goals', { json: { request } }),
  goalAction: async (id, action) => { await api(`/goals/${id}/${action}`, { json: {} }); },
  // Billing is built last; until then the account page shows a preview.
  billing: () => mockSource.billing(),
  changePlan: (plan) => mockSource.changePlan(plan),
};
