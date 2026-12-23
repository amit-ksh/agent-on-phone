/**
 * In-memory mock of the dashboard API with realistic latency and a small live simulator,
 * so every screen works before the backend exists. Swap for the HTTP source with VITE_DATA=http.
 */
import type { StoredFile, ActivityEvent, Agent, AppInfo, Approval, Billing, Goal, Me, Page, Plan, Stats, Task } from './types.ts';
import type { DataSource, LiveEvent } from './source.ts';

const wait = (ms = 250 + Math.random() * 350) => new Promise((r) => setTimeout(r, ms));
const ago = (mins: number) => new Date(Date.now() - mins * 60_000).toISOString();
const ahead = (mins: number) => new Date(Date.now() + mins * 60_000).toISOString();
const id = (p: string) => `${p}_${Math.random().toString(36).slice(2, 10)}`;
const hash = () => `sha256:${Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('')}`;

export const PLANS: Plan[] = [
  { id: 'free', name: 'Free', price: '$0', calls: 50, apps: 3 },
  { id: 'pro', name: 'Pro', price: '$12', calls: 500, apps: 'all' },
  { id: 'team', name: 'Team', price: 'Custom', calls: 5000, apps: 'all' },
];

const CATALOGUE: Array<[string, string, string]> = [
  ['gmail', 'Gmail', 'Email & chat'], ['outlook', 'Outlook', 'Email & chat'], ['slack', 'Slack', 'Email & chat'], ['discord', 'Discord', 'Email & chat'], ['microsoft_teams', 'Teams', 'Email & chat'],
  ['googlecalendar', 'Google Calendar', 'Calendar & meetings'], ['zoom', 'Zoom', 'Calendar & meetings'], ['calendly', 'Calendly', 'Calendar & meetings'],
  ['notion', 'Notion', 'Docs & tasks'], ['googledrive', 'Google Drive', 'Docs & tasks'], ['googlesheets', 'Google Sheets', 'Docs & tasks'], ['googledocs', 'Google Docs', 'Docs & tasks'], ['todoist', 'Todoist', 'Docs & tasks'], ['trello', 'Trello', 'Docs & tasks'],
  ['github', 'GitHub', 'Development'], ['linear', 'Linear', 'Development'], ['jira', 'Jira', 'Development'], ['sentry', 'Sentry', 'Development'], ['vercel', 'Vercel', 'Development'],
  ['stripe', 'Stripe (test mode)', 'Money'], ['hubspot', 'HubSpot', 'Sales'],
];

const state = {
  me: { name: 'Sam Rivera', assistantName: 'kerr', email: 'sam@example.com', phone: '+1 415 555 0134', phoneVerified: true, assistantNumber: '+1 740 555 0199', reachVia: 'sms', preset: 'balanced', calls: 'smart', language: 'auto', languageNow: 'en', languages: [{ code: 'en', name: 'English', calls: true }, { code: 'hi', name: 'Hindi', calls: true }, { code: 'ta', name: 'Tamil', calls: true }, { code: 'bn', name: 'Bengali', calls: false }, { code: 'es', name: 'Spanish', calls: true }], receipts: true, quietHours: { from: '22:00', to: '07:30' } } as Me,
  approvals: [
    { id: 'ap_0', summary: 'Email Lee to move Friday\'s meeting', tier: 'medium', status: 'pending', agent: 'kerr', app: { slug: 'gmail', name: 'Email' }, tool: 'send_email',
      fields: [['To', 'lee@northwind.co'], ['Subject', 'Friday\'s meeting']], body: 'Hi Lee,\n\nCould we move Friday\'s meeting to Tuesday at 3 PM? I\'m travelling on Friday.\n\nBest,\nSam', hash: hash(), reasons: ['sends an email'], via: [], createdAt: ago(2), expiresAt: ahead(240) },
    { id: 'ap_1', summary: 'Email Priya the Q3 report', tier: 'medium', status: 'calling', agent: 'Research agent', app: { slug: 'gmail', name: 'Gmail' }, tool: 'GMAIL_SEND_EMAIL',
      fields: [['To', 'priya@northwind.co'], ['Subject', 'Q3 report']], body: 'Hi Priya,\n\nAttached is the Q3 report. Revenue is up 18% on last quarter.\n\nBest,\nSam', hash: hash(), reasons: ['sends email outside your account'], via: [], createdAt: ago(1), expiresAt: ahead(9) },
    { id: 'ap_2', summary: 'Merge pull request #212 into main', tier: 'high', status: 'pending', agent: 'Coding agent', app: { slug: 'github', name: 'GitHub' }, tool: 'GITHUB_MERGE_A_PULL_REQUEST',
      fields: [['Repo', 'acme/web'], ['PR', '#212 Fix checkout rounding'], ['Method', 'squash']], hash: hash(), reasons: ['merge is irreversible', 'writes to the main branch'], via: [], createdAt: ago(3), expiresAt: ahead(12) },
    { id: 'ap_3', summary: 'Move "Design review" to Friday 3 pm', tier: 'medium', status: 'approved', agent: 'Assistant', app: { slug: 'googlecalendar', name: 'Google Calendar' }, tool: 'GOOGLECALENDAR_UPDATE_EVENT',
      fields: [['Event', 'Design review'], ['New time', 'Fri 3:00–3:30 pm'], ['Guests', '4 people notified']], hash: hash(), reasons: ['notifies 4 guests'], via: ['voice'], createdAt: ago(42), expiresAt: ago(32), result: { ok: true, text: 'Updated · invites sent · 13:18' } },
    { id: 'ap_4', summary: 'Refund $49 to order #1042', tier: 'high', status: 'failed', agent: 'Support agent', app: { slug: 'stripe', name: 'Stripe (test mode)' }, tool: 'STRIPE_CREATE_REFUND',
      fields: [['Charge', 'ch_3Q…8f2'], ['Amount', '$49.00']], hash: hash(), reasons: ['moves money'], via: ['voice', 'SMS code'], createdAt: ago(180), expiresAt: ago(170), result: { ok: false, text: 'Stripe said: charge already refunded (not retried)' } },
    { id: 'ap_5', summary: 'Open GitHub issue "Checkout total off by 1¢"', tier: 'medium', status: 'edited', agent: 'Coding agent', app: { slug: 'github', name: 'GitHub' }, tool: 'GITHUB_CREATE_AN_ISSUE',
      fields: [['Repo', 'acme/web'], ['Title', 'Checkout total off by 1¢'], ['Labels', 'bug, p1']], hash: hash(), reasons: ['creates content others see'], via: ['voice'], createdAt: ago(260), expiresAt: ago(250), result: { ok: true, text: 'Issue #482 opened · label edited by voice' } },
    { id: 'ap_6', summary: 'Post the release note in #launch', tier: 'medium', status: 'cancelled', agent: 'Assistant', app: { slug: 'slack', name: 'Slack' }, tool: 'SLACK_SEND_MESSAGE',
      fields: [['Channel', '#launch']], body: 'v2.3 is live: faster checkout and a new invoices page.', hash: hash(), reasons: ['posts to a shared channel'], via: ['voice'], createdAt: ago(1500), expiresAt: ago(1490) },
  ] as Approval[],
  tasks: [
    { id: 'tk_1', prompt: 'Send Priya the Q3 report and cc finance', status: 'waiting_approval', source: 'agent', steps: ['Found "Q3 report.pdf" in Drive', 'Drafted the email', 'Calling you to approve'], createdAt: ago(2), approvalId: 'ap_1' },
    { id: 'tk_2', prompt: 'Move my design review to Friday afternoon', status: 'done', source: 'call', steps: ['Checked 4 calendars', 'Friday 3 pm works for everyone', 'You approved by voice'], reply: 'Done. Moved to Friday 3 pm and everyone got the update.', createdAt: ago(45) },
    { id: 'tk_3', prompt: 'Find out whether my gym membership auto-renews', status: 'running', source: 'web', steps: ['Searching your inbox for "membership"'], createdAt: ago(0.5) },
  ] as Task[],
  apps: CATALOGUE.map(([slug, name, group]) => ({ slug, name, group, connected: ['gmail', 'googlecalendar', 'github'].includes(slug), account: slug === 'gmail' ? 'sam@example.com' : slug === 'github' ? 'samrivera' : slug === 'googlecalendar' ? 'sam@example.com' : undefined, usedToday: slug === 'gmail' ? 4 : slug === 'github' ? 2 : slug === 'googlecalendar' ? 1 : 0 })) as AppInfo[],
  agents: [
    { id: 'ag_1', name: 'Claude Desktop', kind: 'mcp', keyPrefix: 'pah_live_7Hk2', lastUsed: ago(1), approvals7d: 23, allowedApps: 'all', maxAutoTier: 'low', paused: false },
    { id: 'ag_2', name: 'Coding agent', kind: 'mcp', keyPrefix: 'pah_live_q9Xe', lastUsed: ago(3), approvals7d: 11, allowedApps: ['github', 'linear', 'sentry', 'vercel'], maxAutoTier: 'low', paused: false },
    { id: 'ag_3', name: 'Support agent', kind: 'rest', keyPrefix: 'pah_live_Lm40', lastUsed: ago(180), approvals7d: 4, allowedApps: ['stripe', 'gmail'], maxAutoTier: 'low', paused: true },
  ] as Agent[],
  goals: [{
    id: 'goal_1', title: 'Find a backend job', request: 'Help me get a new backend job; keep applying until I say stop', status: 'running', cadence: 'daily', runs: 4,
    nextRunAt: ahead(60 * 14), lastRunAt: ago(60 * 10), createdAt: ago(60 * 24 * 4), apps: ['gmail'],
    eachRun: 'Search new backend roles (remote, Go or TypeScript), pick up to 3 strong matches, and draft a short tailored email to each hiring contact.',
    needs: [{ question: 'Please send your resume.', answered: true }, { question: 'Which roles and locations?', answered: true }],
    notes: ['Applied: Acme, Senior backend engineer (acme.example/jobs/41)', 'Skipped: Beta Corp, needs on-site in Berlin', 'Applied: Northwind, Platform engineer (northwind.example/careers/9)'], waiting: 2,
    watching: ['https://northwind.example/careers'],
  }] as Goal[],
  billing: { plan: PLANS[1]!, renewsAt: ahead(60 * 24 * 12), card: { brand: 'Visa', last4: '4242' },
    usage: { calls: 138, minutes: 41, tasks: 212, sms: 96, periodStart: ago(60 * 24 * 18), periodEnd: ahead(60 * 24 * 12) },
    invoices: [{ id: 'in_3', date: ago(60 * 24 * 18), amount: '$12.00', status: 'paid' }, { id: 'in_2', date: ago(60 * 24 * 48), amount: '$12.00', status: 'paid' }, { id: 'in_1', date: ago(60 * 24 * 79), amount: '$12.00', status: 'paid' }] } as Billing,
};

/* A long synthetic activity history, to exercise paging and the virtual list. */
const TEMPLATES: Array<[ActivityEvent['kind'], string, string]> = [
  ['executed', 'Email sent to Priya', 'Gmail · approved by voice'], ['call', 'Called you about a GitHub merge', '38 s · approved with SMS code'],
  ['approval', 'Research agent asked to send an email', 'Medium risk'], ['task', 'Task done: summarise unread mail', '12 emails, 3 need replies'],
  ['executed', 'Calendar event moved', 'Google Calendar · 4 guests notified'], ['failed', 'Refund failed', 'Stripe: already refunded · not retried'],
  ['app', 'GitHub connected', 'samrivera'], ['sms', 'Receipt texted to you', '+1 415 ··· 0134'], ['executed', 'Issue #482 opened', 'GitHub · edited by voice'],
];
const HISTORY: ActivityEvent[] = Array.from({ length: 640 }, (_, i) => {
  const [kind, title, detail] = TEMPLATES[i % TEMPLATES.length]!;
  return { id: `ev_${i}`, kind, title, detail, at: ago(2 + i * 37), agent: ['Claude Desktop', 'Coding agent', 'Research agent', 'Assistant'][i % 4] };
});
const live: ActivityEvent[] = [];

type Listener = (e: LiveEvent) => void;
const listeners = new Set<Listener>();
const emit = (e: LiveEvent) => listeners.forEach((l) => l(e));
const log = (kind: ActivityEvent['kind'], title: string, detail?: string) => { const ev = { id: id('ev'), kind, title, detail, at: new Date().toISOString() }; live.unshift(ev); emit({ type: 'activity', event: ev }); };

/* Live simulator: the "calling" approval resolves, then new ones arrive now and then. */
let simStarted = false;
function startSimulator() {
  if (simStarted) return; simStarted = true;
  setTimeout(() => resolve('ap_1', 'edited', ['voice'], 'Sent with 1 edit (18% → 17%) · 14:02'), 14_000);
  const incoming = [
    { summary: 'Reply to Alex about the contract redlines', app: { slug: 'gmail', name: 'Gmail' }, tool: 'GMAIL_REPLY_TO_THREAD', agent: 'Claude Desktop', tier: 'medium' as const, fields: [['To', 'alex@lawfirm.com'], ['Thread', 'Contract v4 redlines']] as Array<[string, string]>, body: 'Thanks Alex, the changes on 4.2 look good. Can we keep the 30-day notice in 7.1?' },
    { summary: 'Deploy web to production', app: { slug: 'vercel', name: 'Vercel' }, tool: 'VERCEL_CREATE_NEW_DEPLOYMENT', agent: 'Coding agent', tier: 'high' as const, fields: [['Project', 'acme-web'], ['Branch', 'main @ 9c1e2'], ['Target', 'production']] as Array<[string, string]> },
  ];
  let n = 0;
  const tick = () => {
    const spec = incoming[n++ % incoming.length]!;
    const a: Approval = { id: id('ap'), status: 'calling', hash: hash(), reasons: spec.tier === 'high' ? ['changes production'] : ['sends email outside your account'], via: [], createdAt: new Date().toISOString(), expiresAt: ahead(10), ...spec };
    state.approvals.unshift(a);
    emit({ type: 'approval', approval: a, isNew: true });
    log('call', `Calling you: ${a.summary}`, `${a.agent} · ${a.tier} risk`);
    setTimeout(() => resolve(a.id, 'approved', spec.tier === 'high' ? ['voice', 'SMS code'] : ['voice'], `${spec.app.name} · done · ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`), 11_000);
    setTimeout(tick, 45_000);
  };
  setTimeout(tick, 26_000);
}
function resolve(apId: string, status: Approval['status'], via: string[], text: string) {
  const a = state.approvals.find((x) => x.id === apId); if (!a || !['pending', 'calling'].includes(a.status)) return;
  Object.assign(a, { status, via, result: { ok: true, text } });
  emit({ type: 'approval', approval: a });
  log('executed', a.summary, text);
  const t = state.tasks.find((x) => x.approvalId === apId);
  if (t) { t.status = 'done'; t.steps.push('You approved by voice', 'Done'); t.reply = 'Done. ' + text; emit({ type: 'task', task: t }); }
}

/* In the demo there is no phone, so the unlock code shows up in the activity list. */
const DEMO_CODE = '123456';
let unlocked = false, newPhone = '', oldConfirmed = false;
let demoFiles: StoredFile[] = [{ id: 'file_1', name: 'Sam Rivera resume.pdf', size: 184_320, source: 'whatsapp', createdAt: ago(60 * 30) }];
const toastDemoCode = () => log('sms', `Demo code: ${DEMO_CODE}`, 'On a real account this goes to your phone');

export const mockSource: DataSource = {
  kind: 'mock',
  subscribe(l) { listeners.add(l); startSimulator(); return () => listeners.delete(l); },
  async me() { await wait(); return { ...state.me }; },
  async updateMe(patch) { await wait(300); Object.assign(state.me, patch); return { ...state.me }; },
  async startPhoneChange(phone) { await wait(400); newPhone = phone; const step = state.me.phone ? 'current' as const : 'new' as const; toastDemoCode(); return { step, ending: (step === 'new' ? phone : state.me.phone).slice(-4) }; },
  async confirmPhoneChange(code) {
    await wait(300);
    if (code !== DEMO_CODE) throw new Error("That code doesn't match.");
    if (state.me.phone && !oldConfirmed) { oldConfirmed = true; return { step: 'new', ending: newPhone.slice(-4) }; }
    oldConfirmed = false; Object.assign(state.me, { phone: newPhone, phoneVerified: true }); return 'done';
  },
  async files() { await wait(); return [...demoFiles]; },
  async addFile(file) { await wait(500); const f: StoredFile = { id: id('file'), name: file.name, size: file.size, source: 'dashboard', createdAt: new Date().toISOString() }; demoFiles.unshift(f); return f; },
  async deleteFile(fileId) { await wait(300); demoFiles = demoFiles.filter((f) => f.id !== fileId); },
  async stats(): Promise<Stats> {
    await wait();
    return { waiting: state.approvals.filter((a) => ['pending', 'calling'].includes(a.status)).length, approvedToday: 9, callsToday: 7, avgDecisionSecs: 14,
      byDay: [['Mon', 6], ['Tue', 9], ['Wed', 4], ['Thu', 12], ['Fri', 8], ['Sat', 3], ['Sun', 9]].map(([label, value]) => ({ label: label as string, value: value as number })) };
  },
  async approvals(filter) {
    await wait();
    const open = (a: Approval) => ['pending', 'calling'].includes(a.status);
    let list = state.approvals.filter((a) => filter?.status === 'waiting' ? open(a) : filter?.status === 'decided' ? !open(a) : true);
    if (filter?.q) { const q = filter.q.toLowerCase(); list = list.filter((a) => `${a.summary} ${a.agent} ${a.app?.name ?? ''}`.toLowerCase().includes(q)); }
    if (filter?.tier) list = list.filter((a) => a.tier === filter.tier);
    return list.map((a) => ({ ...a, editable: [...a.fields.map(([label, value]) => ({ key: label, label, value, long: false })), ...(a.body ? [{ key: 'body', label: 'Message', value: a.body, long: true }] : [])] }));
  },
  async callMe(apId) { await wait(400); const a = state.approvals.find((x) => x.id === apId); if (a) { a.status = 'calling'; emit({ type: 'approval', approval: a }); log('call', `Calling you: ${a.summary}`); } },
  async ringMe() { await wait(400); },
  async cancelApproval(apId) { await wait(300); const a = state.approvals.find((x) => x.id === apId); if (a) { a.status = 'cancelled'; emit({ type: 'approval', approval: a }); log('approval', `Cancelled: ${a.summary}`); } },
  async approve(apId) {
    await wait(300);
    if (!unlocked) return 'code_needed';
    resolve(apId, 'approved', ['dashboard', 'SMS code'], 'Done (demo: nothing was sent)');
    return 'approved';
  },
  async sendUnlockCode() { await wait(300); toastDemoCode(); },
  async unlock(code) { await wait(200); if (code !== DEMO_CODE) throw new Error("That code doesn't match."); unlocked = true; },
  async editApproval(apId, _hash, changed) {
    await wait(300);
    const a = state.approvals.find((x) => x.id === apId)!;
    a.fields = a.fields.map(([k, v]) => [k, changed[k] ?? v]);
    if (changed.body !== undefined) a.body = changed.body;
    a.hash = hash(); emit({ type: 'approval', approval: a });
  },
  async tasks() { await wait(); return state.tasks.map((t) => ({ ...t, steps: [...t.steps] })); },
  async createTask(prompt) {
    await wait(350);
    const t: Task = { id: id('tk'), prompt, status: 'queued', source: 'web', steps: [], createdAt: new Date().toISOString() };
    state.tasks.unshift(t); emit({ type: 'task', task: t });
    setTimeout(() => { t.status = 'running'; t.steps.push('Understood the task'); emit({ type: 'task', task: t }); }, 900);
    setTimeout(() => { t.steps.push('Checked your connected apps'); emit({ type: 'task', task: t }); }, 2600);
    setTimeout(() => { t.status = 'done'; t.steps.push('Nothing risky needed'); t.reply = 'Done. This was a preview task: in mock mode nothing is sent.'; emit({ type: 'task', task: t }); log('task', `Task done: ${prompt.slice(0, 48)}`); }, 5200);
    return t;
  },
  async activity(cursor, kind) {
    await wait(220);
    const all = [...live, ...HISTORY].filter((e) => !kind || e.kind === kind);
    const start = cursor ? Number(cursor) : 0;
    const items = all.slice(start, start + 40);
    return { items, next: start + 40 < all.length ? String(start + 40) : undefined } satisfies Page<ActivityEvent>;
  },
  async apps() { await wait(); return state.apps.map((a) => ({ ...a })); },
  async connectApp(slug, via) {
    await wait(500);
    const app = state.apps.find((a) => a.slug === slug)!;
    if (via === 'browser') { setTimeout(() => finishConnect(slug), 4000); return { url: '#composio-sign-in' }; }
    app.pendingLink = { via, expiresAt: ahead(15) }; emit({ type: 'app', app: { ...app } });
    log('sms', `Sign-in link for ${app.name} sent by ${via === 'sms' ? 'SMS' : 'WhatsApp'}`, 'One use · expires in 15 minutes');
    setTimeout(() => finishConnect(slug), 7000);
    return {};
  },
  async disconnectApp(slug) { await wait(400); const app = state.apps.find((a) => a.slug === slug)!; Object.assign(app, { connected: false, account: undefined, usedToday: 0 }); emit({ type: 'app', app: { ...app } }); log('app', `${app.name} disconnected`); },
  async agents() { await wait(); return state.agents.map((a) => ({ ...a })); },
  async createAgent(name, kind) {
    await wait(500);
    const key = `pah_live_${Math.random().toString(36).slice(2, 6)}${Math.random().toString(36).slice(2, 26)}`;
    const ag: Agent = { id: id('ag'), name, kind, keyPrefix: key.slice(0, 13), approvals7d: 0, allowedApps: 'all', maxAutoTier: 'low', paused: false };
    state.agents.push(ag); return { agent: ag, key };
  },
  async updateAgent(agId, patch) { await wait(300); const ag = state.agents.find((a) => a.id === agId)!; Object.assign(ag, patch); return { ...ag }; },
  async revokeAgent(agId) { await wait(300); state.agents = state.agents.filter((a) => a.id !== agId); },
  async goals() { await wait(); return state.goals.map((g) => ({ ...g })); },
  async goal(goalId) {
    await wait(300);
    const g = state.goals.find((x) => x.id === goalId)!;
    return {
      stopWhen: 'You accept an offer', notes: g.notes, approvals: state.approvals.filter((a) => ['pending', 'calling'].includes(a.status)).slice(0, g.waiting),
      answers: g.needs.map((n, i) => ({ question: n.question, answer: n.answered ? ['Resume.pdf', 'Backend engineer, remote in Europe'][i] : undefined })),
      runs: Array.from({ length: g.runs }, (_, i) => ({ id: `run_${i}`, status: 'done' as const, at: ago(60 * (10 + 24 * i)), result: ['Two strong matches; emails are ready for your yes.', 'Nothing new since yesterday.'][i % 2] })),
    };
  },
  async createGoal(request) {
    await wait(900);
    const g: Goal = { id: id('goal'), title: request.slice(0, 40), request, status: 'setting_up', cadence: 'daily', runs: 0, createdAt: new Date().toISOString(), apps: [], eachRun: 'Planned from your request.', needs: [{ question: 'A few details first (sent to your WhatsApp).', answered: false }], notes: [], waiting: 0, watching: [] };
    state.goals.unshift(g); return { id: g.id };
  },
  async goalAction(goalId, action) {
    await wait(300);
    const g = state.goals.find((x) => x.id === goalId)!;
    if (action !== 'run') g.status = action === 'pause' ? 'paused' : action === 'stop' ? 'stopped' : 'running';
  },
  async billing() { await wait(); return structuredClone(state.billing); },
  async changePlan(planId) { await wait(700); state.billing.plan = PLANS.find((p) => p.id === planId)!; return structuredClone(state.billing); },
};
function finishConnect(slug: string) {
  const app = state.apps.find((a) => a.slug === slug)!;
  Object.assign(app, { connected: true, account: state.me.email, pendingLink: undefined });
  emit({ type: 'app', app: { ...app }, connected: true });
  log('app', `${app.name} connected`, 'Waiting tasks carry on');
}
