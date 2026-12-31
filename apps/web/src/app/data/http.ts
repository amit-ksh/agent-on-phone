/**
 * The real data source: the Agent-O-Phone server's dashboard API (/api, proxied by Vite in development).
 */
import type { ActivityEvent, Agent, AppInfo, Approval, Billing, Checkout, Job, Known, Knows, Me, PhoneStep, Plan, Rules, Stats, StoredFile, Task, TaskStatus } from './types.ts';
import type { DataSource, LiveEvent } from './source.ts';
import { plainKey, saveFile } from '../util.ts';
import { pushState, turnOff, turnOn } from './push.ts';

const OFFLINE = "Can't reach Agent-O-Phone right now. Check your connection, or that the server is running.";

/** Sent when the server no longer knows this browser, so the sign-in page can show (Gate.tsx). */
export const SIGNED_OUT = 'agent-o-phone:signed-out';

async function api<T>(path: string, init: { method?: string; json?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? (init.json !== undefined ? 'POST' : 'GET'),
    headers: { ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  }).catch(() => { throw new Error(OFFLINE); });
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { throw new Error(OFFLINE); } // an error page from a proxy, not Agent-O-Phone
  if (!res.ok && !body) throw new Error(res.status === 401 ? 'You are signed out. Sign in again.' : OFFLINE);
  if (res.status === 401 && body?.code === 'signed_out') { unlockToken = null; window.dispatchEvent(new Event(SIGNED_OUT)); }
  if (!res.ok) throw Object.assign(new Error(body?.error?.message ?? body?.error ?? res.statusText), { code: body?.code as string | undefined });
  return body as T;
}

/* ── Server shapes ── */
interface ServerUser { name: string; assistant_name: string; email: string | null; pending_email?: string | null; phone: string | null; phone_verified_at: string | null; safety_preset: Me['preset']; paused_until: string | null; sms_only: number; always_call: number; quiet_hours_json?: string | null; language?: string; language_auto?: number; languages?: Me['languages']; assistant_number?: string; message_channel?: 'whatsapp' | 'sms' }
interface ServerApproval {
  approval_id: string; status: Approval['status']; summary: string; tier: Approval['tier']; risk_reasons: string[]; agent: string;
  action: { type: string; payload: Record<string, any> }; edited_payload: Record<string, any> | null; action_hash: string;
  confirmed_via: string[]; execution: { status: string; error?: string; via?: string } | null; expires_at: string; created_at: string;
}
interface ServerTask { id: string; prompt: string; status: string; source: string; steps: string[]; doing: string | null; reply: string | null; created_at: string }
interface ServerApps { configured: boolean; catalogue: Array<{ toolkit: string; name: string; group: string }>; connected: Array<{ id: string; toolkit: string; status: string }>; suggested?: Array<{ toolkit: string; why: string }> }

const toMe = (u: ServerUser): Me => ({
  name: u.name, assistantName: u.assistant_name, email: u.email ?? '', pendingEmail: u.pending_email ?? undefined, phone: u.phone ?? '', phoneVerified: !!u.phone_verified_at, assistantNumber: u.assistant_number ?? '',
  reachVia: u.message_channel ?? 'whatsapp', preset: u.safety_preset, pausedUntil: u.paused_until ?? undefined, calls: u.sms_only ? 'never' : u.always_call ? 'always' : 'smart', receipts: true,
  language: u.language_auto === 0 ? u.language ?? 'en' : 'auto', languageNow: u.language ?? 'en', languages: u.languages ?? [],
  quietHours: u.quiet_hours_json ? JSON.parse(u.quiet_hours_json) as Me['quietHours'] : undefined,
});

interface ServerBilling {
  available: boolean; test: boolean; plan: Plan['id']; plans: Array<Omit<Plan, 'apps'> & { apps: number | null }>; trial_days: number; status: string | null; renews_at: string | null; ends_at: string | null;
  card: Billing['card'] | null; usage: { calls: number; minutes: number; tasks: number; period_start: string }; invoices: Billing['invoices'];
}
interface ServerFile { id: string; name: string; size: number; source: StoredFile['source']; created_at: string }
const toFile = ({ created_at, ...f }: ServerFile): StoredFile => ({ ...f, createdAt: created_at });

const APP_NAMES: Record<string, string> = { gmail: 'Gmail', outlook: 'Outlook', slack: 'Slack', github: 'GitHub', googlecalendar: 'Google Calendar', notion: 'Notion', linear: 'Linear' };
const appName = (slug: string) => APP_NAMES[slug] ?? slug.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const editable = (o: Record<string, unknown>) => Object.entries(o)
  .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
  .map(([key, v]) => ({ key, label: plainKey(key), value: String(v), long: String(v).length > 80 || /body|text|content|description/.test(key) }));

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
  if (a.action.type === 'check_in_calls') {
    const days = p.days ? p.days.map((d: string) => d[0]!.toUpperCase() + d.slice(1)).join(', ') : 'Every day';
    return { ...base, app: { slug: 'phone', name: 'Regular calls' }, tool: 'check_in_calls', body: p.say.join(' '), result: result?.ok ? { ok: true, text: 'Booked' } : result,
      fields: [['Call', `${p.name}, ${p.to}`], ['When', `${days} at ${p.at.join(' and ')}${p.zone_name ? ` (${p.zone_name})` : ''}`], ['Until', new Date(`${p.until}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })]] };
  }
  if (a.action.type === 'order') {
    const cash = (c: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: p.currency }).format(c / 100);
    return { ...base, app: { slug: 'store', name: p.store_name }, tool: 'order', fields: [...p.items.map((i: { qty: number; name: string; price_cents: number }): [string, string] => [`${i.qty} × ${i.name}`, cash(i.qty * i.price_cents)]), ...p.fees.map((f: { label: string; cents: number }): [string, string] => [f.label, cash(f.cents)]), ['Total', cash(p.total_cents)], ['Deliver to', p.address], ['Pay with', p.pay_with]], result };
  }
  if (a.action.type === 'tool_call') {
    return { ...base, app: { slug: p.toolkit, name: appName(p.toolkit) }, tool: p.tool, fields: [['App', appName(p.toolkit)]], args: p.arguments, editable: editable(p.arguments ?? {}), result };
  }
  return { ...base, tool: a.action.type, fields: [], args: p, editable: editable(p), result };
}

const SOURCES: Record<string, Task['source']> = { dashboard: 'web', voice: 'call', sms: 'sms', whatsapp: 'whatsapp', email: 'email' };
const toTask = (t: ServerTask): Task => ({
  id: t.id, prompt: t.prompt, status: t.status as TaskStatus, source: SOURCES[t.source] ?? 'agent', steps: t.steps, doing: t.doing ?? undefined, reply: t.reply ?? undefined, createdAt: t.created_at,
});

type ServerJob = Omit<Job, 'when' | 'next' | 'nextAt' | 'news' | 'doing'> & { when: string | null; next: string | null; next_at: string | null; news: string | null; doing: string | null };
const toJob = ({ when, next, next_at, news, doing, ...j }: ServerJob): Job => ({ ...j, doing: doing ?? undefined, when: when ?? undefined, next: next ?? undefined, nextAt: next_at ?? undefined, news: news ?? undefined });
interface ServerRules { spend_limit: { cents: number; currency: string }; read_email: boolean; never: string[] }
const toRules = (r: ServerRules): Rules => ({ limit: r.spend_limit.cents / 100, currency: r.spend_limit.currency, readEmail: r.read_email, never: r.never });

let connectionIds: Record<string, string> = {};
/** Proof that the phone code was entered. Kept only in this tab's memory: reloading the page locks approving again. */
let unlockToken: string | null = null;

const pushServer = {
  key: async () => (await api<{ key: string | null }>('/push')).key,
  add: async (device: PushSubscriptionJSON, again = false) => (await api<{ on: boolean }>('/push', { json: { device, again } })).on,
  remove: async (endpoint: string) => { await api('/push', { method: 'DELETE', json: { endpoint } }); },
};

export const httpSource: DataSource = {
  kind: 'http',
  subscribe(listener) {
    // Any server event means something changed; the hooks refetch what's on screen.
    let es: EventSource, lost = false, again = 0;
    const connect = () => {
      es = new EventSource('/api/events');
      // What happened while the connection was away was missed, so everything is fetched again.
      es.onopen = () => { if (lost) listener({ type: 'refresh', scope: 'all' }); lost = false; };
      // Browsers reconnect by themselves, but give up when a server that is restarting answers with an error page.
      es.onerror = () => { lost = true; if (es.readyState === EventSource.CLOSED) again = window.setTimeout(connect, 5000); };
      es.onmessage = heard;
    };
    const heard = (m: MessageEvent<string>) => {
      const e = JSON.parse(m.data) as { type: string; taskId: string; kind: string; message: string };
      if (e.type === 'task.event' && (e.kind === 'tool' || e.kind === 'note')) return listener({ type: 'step', taskId: e.taskId, text: e.message, tool: e.kind === 'tool' });
      const scope: Extract<LiveEvent, { type: 'refresh' }>['scope'] = e.type.startsWith('approval') ? 'approvals' : e.type.startsWith('task') ? 'tasks' : e.type.startsWith('call') ? 'approvals' : 'all';
      listener({ type: 'refresh', scope });
    };
    connect();
    return () => { window.clearTimeout(again); es.close(); };
  },
  welcome: () => api('/welcome'),
  startSignIn: async (phone, via) => { await api('/signin', { json: { phone, via } }); },
  confirmSignIn: async (phone, code) => { await api('/signin/confirm', { json: { phone, code } }); },
  signOut: async () => { await turnOff(pushServer).catch(() => {}); unlockToken = null; connectionIds = {}; await api('/signout', { json: {} }); },
  push: () => pushState(pushServer),
  setPush: (on) => (on ? turnOn(pushServer) : turnOff(pushServer)),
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
  exportData: async () => { saveFile(`agent-o-phone-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await api<object>('/account/export'), null, 2)); },
  async deleteAccount() {
    if (!unlockToken) return 'code_needed';
    try {
      await api('/account/delete', { json: {}, headers: { 'x-approval-unlock': unlockToken } });
      unlockToken = null;
      return 'deleted';
    } catch (e) {
      if ((e as { code?: string }).code !== 'unlock_required') throw e;
      unlockToken = null;
      return 'code_needed';
    }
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
    return r.catalogue.map((a): AppInfo => ({ slug: a.toolkit, name: a.name, group: a.group, connected: a.toolkit in connectionIds, why: r.suggested?.find((s) => s.toolkit === a.toolkit)?.why }));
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
    const rows = await api<Array<{ id: string; name: string; status: string; last_used_at: string | null; approvals_7d: number; paused: number | null; key_prefix: string | null }>>('/agents');
    return rows.filter((r) => r.status === 'active').map((r): Agent => ({
      id: r.id, name: r.name, kind: 'mcp', keyPrefix: r.key_prefix ?? '', lastUsed: r.last_used_at ?? undefined, approvals7d: r.approvals_7d, paused: !!r.paused,
    }));
  },
  async createAgent(name, kind) {
    const r = await api<{ agentId: string; key: string }>('/agents', { json: { name } });
    return { key: r.key, agent: { id: r.agentId, name, kind, keyPrefix: r.key.slice(0, 13), approvals7d: 0, paused: false } };
  },
  pauseAgent: async (id, paused) => { await api(`/agents/${id}`, { method: 'PATCH', json: { paused } }); },
  revokeAgent: async (id) => { await api(`/agents/${id}/revoke`, { json: {} }); },
  jobs: async () => (await api<ServerJob[]>('/jobs')).map(toJob),
  async job(id) {
    const r = await api<{ does: string | null; stop_when: string | null; recipe: string | null; answers: Array<{ question: string; answer: string | null }>; notes: string[]; uses: string[]; watching: string[]; steps: string[]; details: string | null; approvals: ServerApproval[]; runs_list: Array<{ id: string; status: string; at: string; result: string | null }> }>(`/jobs/${id}`);
    return {
      does: r.does ?? undefined, stopWhen: r.stop_when ?? undefined, recipe: r.recipe ?? undefined, answers: r.answers.map((a) => ({ question: a.question, answer: a.answer ?? undefined })), notes: r.notes, uses: r.uses, watching: r.watching,
      steps: r.steps, details: r.details ?? undefined, approvals: r.approvals.map(toApproval), runs: r.runs_list.map((x) => ({ id: x.id, status: x.status as TaskStatus, at: x.at, result: x.result ?? undefined })),
    };
  },
  jobAction: async (id, action, text) => (await api<{ said?: string }>(`/jobs/${id}/${action}`, { json: { text } })).said,
  async knows() {
    const r = await api<{ records: Array<Omit<Known, 'amount' | 'amountValue' | 'currency' | 'date' | 'days' | 'onList' | 'active'> & { amount: string | null; amount_value: number | null; currency: string | null; date: string | null; days: number | null; on_list: boolean; status: string }>; spending: Array<{ total: string; same_days_last_month: string; change: string | null; by_kind: Record<string, string> }>; recipes: Knows['recipes']; gaps: Knows['gaps'] }>('/knows');
    return {
      records: r.records.map(({ amount, amount_value, currency, date, days, on_list, status, ...k }) => ({ ...k, amount: amount ?? undefined, amountValue: amount_value ?? undefined, currency: currency ?? undefined, date: date ?? undefined, days: days ?? undefined, onList: on_list, active: status === 'active' })),
      spending: r.spending.map((s) => ({ total: s.total, lastMonth: s.same_days_last_month, change: s.change ?? undefined, byKind: s.by_kind })), recipes: r.recipes, gaps: r.gaps,
    };
  },
  editKnown: async (id, p) => { await api(`/knows/${id}`, { method: 'PATCH', json: { name: p.name, amount: p.amount, date: p.date, on_shopping_list: p.onList } }); },
  forget: async (id) => { await api(`/knows/${id}`, { method: 'DELETE' }); },
  rules: async () => toRules(await api<ServerRules>('/rules')),
  async saveRules(patch) {
    const now = { ...toRules(await api<ServerRules>('/rules')), ...patch };
    try {
      await api('/rules', { method: 'PUT', json: { spend_limit: { cents: Math.round(now.limit * 100), currency: now.currency }, read_email: now.readEmail, never: now.never }, headers: unlockToken ? { 'x-approval-unlock': unlockToken } : {} });
      return 'saved';
    } catch (e) {
      if ((e as { code?: string }).code !== 'unlock_required') throw e;
      unlockToken = null;
      return 'code_needed';
    }
  },
  async billing() {
    const b = await api<ServerBilling>('/billing');
    const plan = (id: string): Plan => { const p = b.plans.find((x) => x.id === id)!; return { ...p, apps: p.apps ?? 'all' }; };
    return {
      available: b.available, test: b.test, plan: plan(b.plan), pro: plan('pro'), trialDays: b.trial_days, status: b.status ?? undefined, renewsAt: b.renews_at ?? undefined, endsAt: b.ends_at ?? undefined, card: b.card ?? undefined,
      usage: { calls: b.usage.calls, minutes: b.usage.minutes, tasks: b.usage.tasks, periodStart: b.usage.period_start }, invoices: b.invoices,
    };
  },
  async startCheckout() { const c = await api<{ transaction_id: string; client_token: string; environment: Checkout['environment'] }>('/billing/checkout', { method: 'POST' }); return { transactionId: c.transaction_id, clientToken: c.client_token, environment: c.environment }; },
  checkPayment: async (id) => (await api<{ pro: boolean }>('/billing/check', { json: { transaction_id: id } })).pro,
  billingPortal: async () => (await api<{ url: string }>('/billing/portal', { method: 'POST' })).url,
  invoice: async (id) => (await api<{ url: string }>(`/billing/invoices/${id}`, { method: 'POST' })).url,
};
