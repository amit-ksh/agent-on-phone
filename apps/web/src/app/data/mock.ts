/**
 * In-memory mock of the dashboard API with realistic latency and a small live simulator,
 * so every screen works before the backend exists. Swap for the HTTP source with VITE_DATA=http.
 */
import type { StoredFile, ActivityEvent, Agent, AppInfo, Approval, Billing, Job, JobDetail, Knows, Me, Page, Plan, Rules, Stats, Task } from './types.ts';
import type { DataSource, LiveEvent } from './source.ts';
import { saveFile } from '../util.ts';

const wait = (ms = 250 + Math.random() * 350) => new Promise((r) => setTimeout(r, ms));
const ago = (mins: number) => new Date(Date.now() - mins * 60_000).toISOString();
const ahead = (mins: number) => new Date(Date.now() + mins * 60_000).toISOString();
const id = (p: string) => `${p}_${Math.random().toString(36).slice(2, 10)}`;
const hash = () => `sha256:${Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const PRO: Plan = { id: 'pro', name: 'Pro', price: '$12', calls: 500, apps: 'all' };

const CATALOGUE: Array<[string, string, string]> = [
  ['gmail', 'Gmail', 'Email & chat'], ['outlook', 'Outlook', 'Email & chat'], ['slack', 'Slack', 'Email & chat'], ['discord', 'Discord', 'Email & chat'], ['microsoft_teams', 'Teams', 'Email & chat'],
  ['googlecalendar', 'Google Calendar', 'Calendar & meetings'], ['zoom', 'Zoom', 'Calendar & meetings'], ['calendly', 'Calendly', 'Calendar & meetings'],
  ['notion', 'Notion', 'Docs & tasks'], ['googledrive', 'Google Drive', 'Docs & tasks'], ['googlesheets', 'Google Sheets', 'Docs & tasks'], ['googledocs', 'Google Docs', 'Docs & tasks'], ['todoist', 'Todoist', 'Docs & tasks'], ['trello', 'Trello', 'Docs & tasks'],
  ['github', 'GitHub', 'Development'], ['linear', 'Linear', 'Development'], ['jira', 'Jira', 'Development'], ['sentry', 'Sentry', 'Development'], ['vercel', 'Vercel', 'Development'],
  ['stripe', 'Stripe (test mode)', 'Money'], ['hubspot', 'HubSpot', 'Sales'],
];

const state = {
  me: { name: 'Sam Rivera', assistantName: 'Agent-O-Phone', email: 'sam@example.com', phone: '+1 415 555 0134', phoneVerified: true, assistantNumber: '+1 740 555 0199', reachVia: 'sms', preset: 'balanced', calls: 'smart', language: 'auto', languageNow: 'en', languages: [{ code: 'en', name: 'English', calls: true }, { code: 'hi', name: 'Hindi', calls: true }, { code: 'ta', name: 'Tamil', calls: true }, { code: 'bn', name: 'Bengali', calls: false }, { code: 'es', name: 'Spanish', calls: true }], receipts: true, quietHours: { from: '22:00', to: '07:30' } } as Me,
  approvals: [
    { id: 'ap_0', summary: 'Email Lee to move Friday\'s meeting', tier: 'medium', status: 'pending', agent: 'Agent-O-Phone', app: { slug: 'gmail', name: 'Email' }, tool: 'send_email',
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
  apps: CATALOGUE.map(([slug, name, group]) => ({ slug, name, group, connected: ['gmail', 'github'].includes(slug), why: slug === 'googlecalendar' ? 'See your day and add to it. Free' : undefined, account: slug === 'gmail' ? 'sam@example.com' : slug === 'github' ? 'samrivera' : slug === 'googlecalendar' ? 'sam@example.com' : undefined, usedToday: slug === 'gmail' ? 4 : slug === 'github' ? 2 : slug === 'googlecalendar' ? 1 : 0 })) as AppInfo[],
  agents: [
    { id: 'ag_1', name: 'Claude Desktop', kind: 'mcp', keyPrefix: 'pah_live_7Hk2', lastUsed: ago(1), approvals7d: 23, paused: false },
    { id: 'ag_2', name: 'Coding agent', kind: 'mcp', keyPrefix: 'pah_live_q9Xe', lastUsed: ago(3), approvals7d: 11, paused: false },
    { id: 'ag_3', name: 'Support agent', kind: 'rest', keyPrefix: 'pah_live_Lm40', lastUsed: ago(180), approvals7d: 4, paused: true },
  ] as Agent[],
  jobs: [
    { id: 'goal_1', title: 'Find a backend job', request: 'Help me get a new backend job; keep applying until I say stop', group: 'waiting', status: 'Needs your yes', repeats: true, when: 'every day at 9:00 AM', next: 'tomorrow at 9:00 AM', nextAt: ahead(1500), waiting: 2, runs: 4, at: ago(600), actions: ['run', 'pause', 'change', 'stop'] },
    { id: 'tk_3', title: 'Find out whether my gym membership auto-renews', request: 'Find out whether my gym membership auto-renews', group: 'working', status: 'Working', repeats: false, doing: 'Reading the gym\'s terms', waiting: 0, runs: 1, at: ago(0.5), actions: ['stop'] },
    { id: 'goal_2', title: 'Medicine', request: 'remind me to take my medicine at 9 every night', group: 'scheduled', status: 'Scheduled', repeats: true, when: 'every day at 9:00 PM', next: 'today at 9:00 PM', nextAt: ahead(300), news: 'Time to take your medicine', waiting: 0, runs: 12, at: ago(1200), actions: ['pause', 'change', 'stop'] },
    { id: 'goal_3', title: 'Morning message', request: 'every morning send me what is coming up', group: 'scheduled', status: 'Scheduled', repeats: true, when: 'every day at 8:00 AM', next: 'tomorrow at 8:00 AM', nextAt: ahead(1440), news: 'Dentist at 11. Electricity is due on Friday. You are probably low on rice.', waiting: 0, runs: 5, at: ago(700), actions: ['run', 'pause', 'change', 'stop'] },
    { id: 'tk_2', title: 'Move my design review to Friday afternoon', request: 'Move my design review to Friday afternoon', group: 'done', status: 'Done', repeats: false, news: 'Moved to Friday 3 pm and everyone got the update.', waiting: 0, runs: 1, at: ago(45), actions: [] },
  ] as Job[],
  knows: {
    records: [
      { id: 'r1', kind: 'bill', name: 'Electricity', amount: '₹1,240 every month', amountValue: 1240, currency: 'INR', date: ahead(60 * 24 * 3).slice(0, 10), days: 3, low: false, onList: false, facts: ['due in 3 days', 'last time ₹1,240, 30% more than the time before'], details: {}, active: true, source: 'you' },
      { id: 'r2', kind: 'item', name: 'Milk', low: true, onList: true, facts: ['last bought 4 days ago'], details: {}, active: true, source: 'you' },
      { id: 'r3', kind: 'item', name: 'Rice', low: true, onList: false, facts: ['last bought 19 days ago', 'usually bought every 20 days', 'probably running low'], details: { size: '5 kg' }, active: true, source: 'you' },
      { id: 'r4', kind: 'person', name: 'Mom', date: ahead(60 * 24 * 81).slice(0, 10), days: 81, low: false, onList: false, facts: ['birthday in 81 days'], details: {}, active: true, source: 'you' },
      { id: 'r5', kind: 'subscription', name: 'Netflix', amount: '₹649 every month', amountValue: 649, currency: 'INR', date: ahead(60 * 24 * 40).slice(0, 10), days: 40, low: false, onList: false, facts: ['renews in 40 days'], details: {}, active: true, source: 'a job' },
      { id: 'r6', kind: 'parcel', name: 'Desk lamp', low: false, onList: false, facts: [], details: { courier: 'Delhivery' }, active: false, source: 'you' },
    ],
    spending: [{ total: '₹8,420', lastMonth: '₹7,300', change: '15% more', byKind: { item: '₹5,180', bill: '₹3,240' } }],
    recipes: [{ id: 'own_1', title: 'Compare prices', steps: 'Look up the product in live shops, compare the same size and variant, and give the cheapest with its link.' }],
    gaps: [{ missing: 'ordering from Blinkit', times: 2 }],
  } as Knows,
  rules: { limit: 2000, currency: 'INR', readEmail: false, never: ['Never email boss@acme.com'] } as Rules,
  billing: { available: true, test: true, plan: PRO, pro: PRO, trialDays: 0, status: 'active', renewsAt: ahead(60 * 24 * 12), card: { brand: 'Visa', last4: '4242' },
    usage: { calls: 138, minutes: 41, tasks: 212, periodStart: ago(60 * 24 * 30) },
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
let demoPush: 'on' | 'off' = 'off';
let unlocked = false, newPhone = '', oldConfirmed = false;
let demoFiles: StoredFile[] = [{ id: 'file_1', name: 'Sam Rivera resume.pdf', size: 184_320, source: 'whatsapp', createdAt: ago(60 * 30) }];
const toastDemoCode = () => log('sms', `Demo code: ${DEMO_CODE}`, 'On a real account this goes to your phone');

export const mockSource: DataSource = {
  kind: 'mock',
  subscribe(l) { listeners.add(l); startSimulator(); return () => listeners.delete(l); },
  async welcome() { await wait(); return { number: '+14155550199', whatsapp: '+14155550199', open: true }; },
  async startSignIn() { await wait(400); },
  async confirmSignIn() { await wait(400); },
  async signOut() { await wait(200); },
  async me() { await wait(); return { ...state.me }; },
  async updateMe(patch) { await wait(300); Object.assign(state.me, patch); return { ...state.me }; },
  async startPhoneChange(phone) { await wait(400); newPhone = phone; const step = state.me.phone ? 'current' as const : 'new' as const; toastDemoCode(); return { step, ending: (step === 'new' ? phone : state.me.phone).slice(-4) }; },
  async confirmPhoneChange(code) {
    await wait(300);
    if (code !== DEMO_CODE) throw new Error("That code doesn't match.");
    if (state.me.phone && !oldConfirmed) { oldConfirmed = true; return { step: 'new', ending: newPhone.slice(-4) }; }
    oldConfirmed = false; Object.assign(state.me, { phone: newPhone, phoneVerified: true }); return 'done';
  },
  async push() { await wait(); return demoPush; },
  async setPush(on) { await wait(300); return (demoPush = on ? 'on' : 'off'); },
  async exportData() { await wait(400); saveFile('agent-o-phone-demo.json', JSON.stringify(state, null, 2)); },
  async deleteAccount() { await wait(400); return unlocked ? 'deleted' : 'code_needed'; },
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
    setTimeout(() => { t.steps.push('Checking your connected apps'); t.doing = 'Checking your connected apps'; emit({ type: 'task', task: t }); }, 2600);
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
    const ag: Agent = { id: id('ag'), name, kind, keyPrefix: key.slice(0, 13), approvals7d: 0, paused: false };
    state.agents.push(ag); return { agent: ag, key };
  },
  async pauseAgent(agId, paused) { await wait(300); state.agents.find((a) => a.id === agId)!.paused = paused; },
  async revokeAgent(agId) { await wait(300); state.agents = state.agents.filter((a) => a.id !== agId); },
  async jobs() { await wait(); return structuredClone(state.jobs); },
  async job(jobId): Promise<JobDetail> {
    await wait(300);
    const j = state.jobs.find((x) => x.id === jobId)!;
    const search = jobId === 'goal_1';
    return {
      does: !j.when ? undefined : search ? 'Search new backend roles, pick up to 3 strong matches, and draft a short tailored email to each hiring contact.' : j.news, stopWhen: search ? 'You accept an offer' : undefined, recipe: search ? 'Job search' : undefined,
      answers: search ? [{ question: 'Please send your resume.', answer: 'File: Resume.pdf' }, { question: 'Which roles and locations?', answer: 'Backend engineer, remote in Europe' }] : [],
      notes: search ? ['Applied: Acme, Senior backend engineer (acme.example/jobs/41)', 'Skipped: Beta Corp, needs on-site in Berlin'] : [], uses: search ? ['gmail'] : [], watching: search ? ['https://northwind.example/careers'] : [],
      steps: j.when ? [] : state.tasks.find((t) => t.id === jobId)?.steps ?? [], approvals: state.approvals.filter((a) => ['pending', 'calling'].includes(a.status)).slice(0, j.waiting),
      runs: j.when ? Array.from({ length: Math.min(4, j.runs) }, (_, i) => ({ id: `run_${i}`, status: 'done' as const, at: ago(60 * (10 + 24 * i)), result: search ? ['Two strong matches; emails are ready for your yes.', 'Nothing new since yesterday.'][i % 2] : j.news })) : [],
    };
  },
  async jobAction(jobId, action) {
    await wait(400);
    const j = state.jobs.find((x) => x.id === jobId)!;
    if (action === 'pause') Object.assign(j, { status: 'Paused', next: undefined, actions: ['resume', 'change', 'stop'] });
    if (action === 'resume') Object.assign(j, { status: 'Scheduled', actions: ['pause', 'change', 'stop'] });
    if (action === 'stop') Object.assign(j, { group: 'done', status: 'Stopped', next: undefined, waiting: 0, actions: [] });
    return action === 'change' ? `"${j.title}", every day at 10:00 PM` : undefined;
  },
  async knows() { await wait(); return structuredClone(state.knows); },
  async editKnown(knownId, p) { await wait(300); const k = state.knows.records.find((r) => r.id === knownId)!; Object.assign(k, { name: p.name, amountValue: p.amount ?? undefined, date: p.date ?? undefined, onList: p.onList }); },
  async forget(knownId) { await wait(300); state.knows.records = state.knows.records.filter((r) => r.id !== knownId); state.knows.recipes = state.knows.recipes.filter((r) => r.id !== knownId); },
  async rules() { await wait(); return structuredClone(state.rules); },
  async saveRules(patch) {
    await wait(300);
    const more = (patch.limit ?? 0) > state.rules.limit || patch.readEmail === true || (patch.currency !== undefined && patch.currency !== state.rules.currency) || (!!patch.never && state.rules.never.some((n) => !patch.never!.includes(n)));
    if (more && !unlocked) return 'code_needed';
    Object.assign(state.rules, patch); return 'saved';
  },
  async billing() { await wait(); return structuredClone(state.billing); },
  async startCheckout() { await wait(); throw new Error('The demo has no payments.'); },
  async checkPayment() { return false; },
  async billingPortal() { await wait(); throw new Error('The demo has no payments.'); },
  async invoice() { await wait(); throw new Error('The demo has no invoices.'); },
};
function finishConnect(slug: string) {
  const app = state.apps.find((a) => a.slug === slug)!;
  Object.assign(app, { connected: true, account: state.me.email, pendingLink: undefined });
  emit({ type: 'app', app: { ...app }, connected: true });
  log('app', `${app.name} connected`, 'Waiting tasks carry on');
}
