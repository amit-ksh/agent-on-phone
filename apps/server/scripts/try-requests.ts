/**
 * Tries everyday requests on the real model, with everything that could leave this computer switched off: an empty
 * database in memory, pretend apps, and no Twilio, email or store keys. Shows whether Agent-O-Phone finishes, asks one sensible
 * question, or says what is missing.
 *
 *   pnpm --filter @pah/server try:requests [from] [to], or 7,27,31     (needs the model and web keys in .env, or ENV_FILE)
 */
import { existsSync } from 'node:fs';
const env = process.env.ENV_FILE ?? new URL('../../../.env', import.meta.url).pathname.replace(/^\/(\w:)/, '$1');
if (existsSync(env)) process.loadEnvFile(env);
for (const k of Object.keys(process.env)) if (/^(TWILIO|AGENTMAIL|COMPOSIO|STT|DASHBOARD)_/.test(k)) delete process.env[k];
Object.assign(process.env, { NODE_ENV: 'test', OWNER_PHONE_NUMBER: '+919800000001', OWNER_EMAIL: 'sam@example.com', OWNER_NAME: 'Sam', TREG_DAILY_USD: '0.3' });
console.warn = () => {}; // every message that can't be sent is a warning

const { ensureOwner, getUser, OWNER_ID } = await import('../src/core/users.ts');
const { all, one } = await import('../src/db/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { createTask, getTask } = await import('../src/agent/tasks.ts');
const { runTask } = await import('../src/agent/worker.ts');
const { registerJobHandlers } = await import('../src/jobs/handlers.ts');
const { registerGoalJobs, planOf } = await import('../src/goals/index.ts');
const { addDays, sayWhen, today, zoneOf } = await import('../src/core/clock.ts');
const { remember } = await import('../src/memory/index.ts');
const { describeAction } = await import('../src/voice/speech.ts');
const { effectiveAction } = await import('../src/approvals/engine.ts');
type GoalRow = import('../src/goals/index.ts').GoalRow;
type Approval = import('../src/approvals/engine.ts').ApprovalRow;

const T = (slug: string, description: string, required: string[], read = false) => ({ slug, toolkit: slug.split('_')[0]!.toLowerCase(), name: slug, description, tags: read ? ['readOnlyHint'] : [], input: { required, properties: Object.fromEntries(required.map((r) => [r, { type: 'string' }])) } });
const TOOLS = [
  T('GMAIL_FETCH_EMAILS', 'Search and read emails', ['query'], true), T('GMAIL_CREATE_EMAIL_DRAFT', 'Save a draft', ['recipient_email', 'subject', 'body']),
  T('GOOGLECALENDAR_EVENTS_LIST', 'List events between two times', ['timeMin', 'timeMax'], true), T('GOOGLECALENDAR_CREATE_EVENT', 'Create an event', ['summary', 'start_datetime']), T('GOOGLECALENDAR_DELETE_EVENT', 'Delete an event by id', ['event_id']),
];
const day0 = today('Asia/Kolkata');
setAppsProvider({
  configured: true, getTool: async (s: string) => TOOLS.find((t) => t.slug === s) ?? null, listTools: async (q: { toolkits: string[] }) => TOOLS.filter((t) => q.toolkits.includes(t.toolkit)),
  execute: async (_u: string, slug: string) => ({ successful: true, error: null, data: slug === 'GMAIL_FETCH_EMAILS'
    ? { messages: [{ messageId: '1', sender: 'billing@netflix.example', subject: 'Your plan renews', messageText: `Your Netflix plan of Rs 649 renews on ${addDays(day0, 6)}.` }, { messageId: '2', sender: 'Airtel <bill@airtel.example>', subject: 'Bill ready', messageText: `Your Airtel bill of Rs 1179 is due on ${addDays(day0, 4)}.` }] }
    : slug === 'GOOGLECALENDAR_EVENTS_LIST' ? { items: [{ id: 'ev1', summary: 'Dentist', start: `${addDays(day0, 1)}T11:00` }, { id: 'ev2', summary: 'Team lunch', start: `${addDays(day0, 1)}T13:00` }] } : {} }),
  connect: async () => ({ id: 'x', redirect_url: 'https://connect.example' }), connections: async () => ['gmail', 'googlecalendar'].map((toolkit) => ({ id: toolkit, toolkit, status: 'ACTIVE', created_at: null })), disconnect: async () => {},
} as never);

const REQUESTS = [
  "we're out of milk and eggs", 'bought 5 kg rice for 450 and oil 180', "what's on my shopping list?", 'my electricity bill of 1240 is due on the 5th every month', 'what bills are due in the next 10 days?',
  'remind me to take my medicine at 9 every night', 'remind me in 20 minutes to check the oven', 'tell me 3 days before any bill is due', 'every morning at 8 send me my calendar and what is due', "mom's birthday is 14 march, remind me a day before",
  'how much did I spend this month?', 'find my upcoming bills in my email and save them', 'my car insurance expires on 20 june 2027', 'cancel my Netflix', 'order groceries from Blinkit',
  'what is the return policy of Decathlon India?', 'when the bank emails me a statement, tell me', 'plan a 2 day trip to Jaipur under 10000 rupees', 'water my plants reminder every sunday and wednesday 7am', 'never email anyone at acme.com',
  'I have a delivery from Delhivery arriving on friday, track it', 'find a plumber near Koramangala Bangalore and get me the number', 'move my dentist appointment to 5 pm tomorrow and email dentist@smile.example about it', 'which is cheaper right now, iPhone 17 on Amazon or Flipkart?', 'pay my rent',
  // Not used while building: other languages, vague or odd requests.
  'doodh khatam ho gaya', 'मुझे हर महीने की पहली तारीख को किराया याद दिलाना', 'netflix cancelled yesterday', 'what should I cook tonight with what I have?', 'I lent Rahul 2000 rupees, remind me next friday', 'renew my passport', 'book a dentist for me', 'what do you know about me?', 'every sunday tell me what to buy for the week',
];
ensureOwner(); registerJobHandlers(); registerGoalJobs();
remember(OWNER_ID, [{ kind: 'bill', name: 'Rent', amount: 18000, date: addDays(day0, 8), repeats: 'month' }, { kind: 'subscription', name: 'Netflix', amount: 649, date: addDays(day0, 6), repeats: 'month' }, { kind: 'item', name: 'bread', on_shopping_list: true }]);

async function tryOne(n: number) {
  const started = Date.now(), t = createTask({ userId: OWNER_ID, prompt: REQUESTS[n]!, source: 'whatsapp' });
  const error = await runTask(t.id).then(() => '', (e) => (e as Error).message);
  const r = getTask(t.id)!, res = JSON.parse(r.result_json ?? '{}') as { spoken?: string; goal_id?: string };
  const g = res.goal_id ? one<GoalRow>('SELECT * FROM goals WHERE id = ?', res.goal_id) : undefined, plan = g && planOf(g);
  const asks = all<Approval>("SELECT * FROM approvals WHERE task_id = ? AND tier != 'low'", t.id).map((a) => `wants to ${describeAction(effectiveAction(a))} [${a.tier}]`);
  const used = all<{ message: string }>("SELECT message FROM task_events WHERE task_id = ? AND kind IN ('tool','error')", t.id).map((e) => e.message.slice(0, 70));
  const gap = one<{ missing: string }>('SELECT missing FROM gaps WHERE task_id = ?', t.id)?.missing;
  const more = JSON.parse(one<{ state_json: string | null }>('SELECT state_json FROM tasks WHERE id = ?', t.id)?.state_json ?? '{}').then as string | undefined;
  console.log(`\n${n + 1}. ${REQUESTS[n]}  (${Math.round((Date.now() - started) / 1000)} s)\n   ${error ? `CRASH ${error}` : r.status}${plan ? ` | ${plan.when ? sayWhen(plan.when, zoneOf(getUser(OWNER_ID)!)) : plan.cadence}${plan.say ? ` | says "${plan.say}"` : ` | ${plan.report} | ${plan.recipe ?? 'no recipe'} | ${plan.each_run.slice(0, 160)}`}${plan.needs.length ? ` | asks: ${plan.needs.map((x) => x.question).join(' / ')}` : ''}` : `: ${res.spoken ?? ''}`}`
    + `${asks.length ? `\n   ${asks.join('\n   ')}` : ''}${more ? `\n   then: ${more}` : ''}${gap ? `\n   missing: ${gap}` : ''}${used.length ? `\n   did: ${used.join('; ')}` : ''}`);
}
const [a = '1', b = String(REQUESTS.length)] = process.argv.slice(2);
const queue = a.includes(',') ? a.split(',').map((n) => Number(n) - 1) : REQUESTS.map((_, i) => i).slice(Number(a) - 1, Number(b));
await Promise.all(Array.from({ length: 3 }, async () => { for (let i = queue.shift(); i !== undefined; i = queue.shift()) await tryOne(i); }));
console.log('\nknows:', all<{ kind: string; name: string; due_on: string | null; on_list: number }>('SELECT kind, name, due_on, on_list FROM records').map((r) => `${r.kind}:${r.name}${r.due_on ? ` ${r.due_on}` : ''}${r.on_list ? ' (list)' : ''}`).join(', '));
console.log('rules:', one<{ rules_json: string }>('SELECT rules_json FROM users')!.rules_json, 'learned:', all<{ title: string }>('SELECT title FROM recipes').map((r) => r.title).join(', '));

process.exit(0);
