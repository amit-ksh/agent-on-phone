import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+919800000001';
process.env.LLM_FAST = 'script:any';
process.env.LLM_SMART = 'script:any';

const { ensureOwner, getUser, OWNER_ID } = await import('../src/core/users.ts');
const { all, one, run } = await import('../src/db/index.ts');
const { registerProvider } = await import('../src/llm/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { answerTask, createTask, getTask } = await import('../src/agent/tasks.ts');
const { runTask } = await import('../src/agent/worker.ts');
const { registerJobHandlers } = await import('../src/jobs/handlers.ts');
const { drainJobs } = await import('../src/jobs/queue.ts');
const { getApproval, decide, createApproval, effectiveAction, applyEdit } = await import('../src/approvals/engine.ts');
const { executeApproval } = await import('../src/executors/index.ts');
const { changeGoal, createGoal, getGoal, GoalPlan, registerGoalJobs, setGoalStatus } = await import('../src/goals/index.ts');
const { jobAction, jobDetail, listJobs } = await import('../src/goals/list.ts');
const { addDays, today } = await import('../src/core/clock.ts');
const { recall, remember } = await import('../src/memory/index.ts');
const { registerRecipeJobs, learnedRecipes } = await import('../src/recipes/index.ts');
const { addStore, placeOrder } = await import('../src/stores/index.ts');
const { rulesOf } = await import('../src/core/rules.ts');
const { buildApp } = await import('../src/index.ts');
const { applyControls } = await import('../src/orchestrator/triage.ts');
type Msg = import('../src/llm/types.ts').Msg;

let mails: unknown[] = [], sent: string[] = [], apps = ['gmail'];
setAppsProvider({
  configured: true, getTool: async (slug: string) => ({ slug, toolkit: 'gmail', name: slug, description: '', tags: slug.includes('FETCH') ? ['readOnlyHint'] : [], input: {} }), listTools: async () => [],
  execute: async (_u: string, slug: string, args: Record<string, unknown>) => { if (slug === 'GMAIL_FETCH_EMAILS') return { successful: true, data: { messages: mails }, error: null }; sent.push(String(args.recipient_email)); return { successful: true, data: { id: 'm1' }, error: null }; },
  connect: async () => ({ id: 'cr', redirect_url: 'https://connect.example' }),
  connections: async () => apps.map((toolkit) => ({ id: `ca_${toolkit}`, toolkit, status: 'ACTIVE', created_at: null })), disconnect: async () => {},
} as never);

/** What the model does, turn by turn. Router and planner prompts get their own answers. */
let turns: Array<Array<{ name: string; args: Record<string, unknown> }>> = [], plan: Record<string, unknown> = {}, route: Record<string, unknown> = {}, prompts: Msg[][] = [];
registerProvider({
  name: 'script', async *stream() { yield ''; },
  async chat(_m: string, messages: Msg[], opts: { tools?: unknown[] }) {
    const system = messages[0]!.content;
    const text = (o: unknown) => ({ text: JSON.stringify(o), toolCalls: [], stop: 'end' as const, provider: 'script', model: 'any', message: { role: 'assistant' as const, content: JSON.stringify(o) } });
    if (system.startsWith('You route requests')) return text(route);
    if (system.startsWith('You plan work') || system.startsWith('You change a planned job')) return text(plan);
    if (system.includes('Write a short recipe')) return text({ general: true, title: 'Compare prices', use_for: 'comparing prices', steps: 'Use recall, then spending, then remember.' });
    if (!opts.tools?.length) return text({ text: 'it says hello' });
    prompts.push(structuredClone(messages));
    const toolCalls = (turns.shift() ?? [{ name: 'finish', args: { spoken: 'Nothing left.', details: '' } }]).map((c, i) => ({ id: `c${prompts.length}_${i}`, ...c }));
    return { text: '', toolCalls, stop: 'tool_use' as const, provider: 'script', model: 'any', message: { role: 'assistant' as const, content: '', toolCalls } };
  },
} as never);
const mail = (to: string, then?: string) => ({ name: 'propose_email', args: { to: [to], subject: 'Hi', body: 'Hello', summary: 'x', ...(then ? { then } : {}) } });
const finish = (spoken = 'All done.', more = {}) => ({ name: 'finish', args: { spoken, details: '', ...more } });

ensureOwner(); registerJobHandlers(); registerGoalJobs(); registerRecipeJobs();
beforeEach(() => {
  for (const t of ['goal_links', 'goals', 'asks', 'outbox', 'jobs', 'gaps', 'recipes', 'records']) run(`DELETE FROM ${t}`);
  run("UPDATE tasks SET status = 'cancelled'"); run("UPDATE approvals SET status = 'cancelled' WHERE status IN ('pending','calling')"); run("UPDATE users SET rules_json = '{}'"); run('DELETE FROM kv');
  turns = []; prompts = []; sent = []; mails = []; plan = {}; route = {}; apps = ['gmail'];
});
const newTask = (prompt: string, source = 'mcp') => createTask({ userId: OWNER_ID, prompt, source });
const approvalsOf = (id: string) => all<{ id: string }>("SELECT id FROM approvals WHERE task_id = ? AND tier != 'low' ORDER BY rowid", id).map((a) => getApproval(a.id)!);
const yes = async (id: string) => { const a = await decide(id, 'approve', ['whatsapp']); await executeApproval(id, a.action_hash); };
const due = (kind: string) => run("UPDATE jobs SET run_at = '2020-01-01T00:00:00.000Z' WHERE kind = ? AND done_at IS NULL", kind);

test('a job with several steps carries on after each yes, and never repeats a step', async () => {
  const t = newTask('Email a@acme.example, then b@acme.example');
  turns = [[mail('a@acme.example', 'email b@acme.example')]];
  await runTask(t.id);
  assert.equal(getTask(t.id)!.status, 'waiting_approval');
  const [a] = approvalsOf(t.id);
  await yes(a!.id);
  assert.equal(getTask(t.id)!.status, 'queued', 'more to do');
  turns = [[mail('b@acme.example')]];
  await runTask(t.id);
  const last = prompts.at(-1)!.at(-1)!.content;
  assert.match(last, /a@acme\.example.*DONE/); assert.match(last, /Still to do: email b@acme\.example/);
  await yes(approvalsOf(t.id)[1]!.id);
  assert.equal(getTask(t.id)!.status, 'done', 'the last step ends it without another run');
  assert.deepEqual(sent, ['a@acme.example', 'b@acme.example']);
});

test('steps prepared together wait together; a no to one does not stop the other', async () => {
  const t = newTask('Email a@acme.example and b@acme.example');
  turns = [[mail('a@acme.example'), mail('b@acme.example')]];
  await runTask(t.id);
  const [a, b] = approvalsOf(t.id);
  await decide(b!.id, 'cancel', ['whatsapp']); await drainJobs(['task.resume']);
  assert.equal(getTask(t.id)!.status, 'waiting_approval');
  await yes(a!.id);
  assert.equal(getTask(t.id)!.status, 'done');
  assert.deepEqual(sent, ['a@acme.example']);
});

test('a no ends the job, even if there was more to do', async () => {
  const t = newTask('Email a@acme.example then b');
  turns = [[mail('a@acme.example', 'more')]];
  await runTask(t.id);
  await decide(approvalsOf(t.id)[0]!.id, 'cancel', ['whatsapp']); await drainJobs(['task.resume', 'task.run']);
  assert.equal(getTask(t.id)!.status, 'cancelled');
  assert.equal(prompts.length, 1);
});

test('an answer continues the same work instead of starting again', async () => {
  const t = newTask('Email Sam');
  turns = [[{ name: 'recall', args: { search: 'sam' } }], [{ name: 'ask_user', args: { question: 'What is his address?' } }]];
  await runTask(t.id);
  assert.equal(getTask(t.id)!.status, 'waiting_answer');
  answerTask(t.id, 'sam@acme.example');
  turns = [[mail('sam@acme.example')]];
  await runTask(t.id);
  assert.ok(prompts.at(-1)!.some((m) => m.role === 'tool' && m.name === 'recall'), 'it still knows what it looked up');
  assert.match(prompts.at(-1)!.at(-1)!.content, /sam@acme\.example/);
  assert.equal(approvalsOf(t.id).length, 1);
});

const goal = (p: Record<string, unknown>) => createGoal(OWNER_ID, 'the request', GoalPlan.parse({ title: 'Medicine', each_run: 'x', ...p }));
const spoken = (goalId: string) => all<{ result_json: string }>("SELECT t.result_json FROM tasks t JOIN goal_links l ON l.ref_id = t.id WHERE l.goal_id = ? AND l.kind = 'run' ORDER BY t.rowid", goalId).map((r) => JSON.parse(r.result_json ?? '{}').spoken as string);

test('a reminder goes out at its time without AI, and books the next one', async () => {
  const g = await goal({ say: 'Take your medicine', when: { type: 'every', unit: 'day', at: '21:00' } });
  assert.equal(g.status, 'running');
  assert.equal(new Date(g.next_run_at!).getUTCHours() * 60 + new Date(g.next_run_at!).getUTCMinutes(), 15 * 60 + 30, '9 PM in India');
  assert.equal(await drainJobs(['goal.run']), 0, 'not yet');
  run('UPDATE goals SET next_run_at = ?', new Date(Date.now() - 1000).toISOString()); due('goal.run');
  await drainJobs(['goal.run']);
  assert.deepEqual(spoken(g.id), ['Take your medicine']);
  assert.equal(prompts.length, 0);
  assert.ok(getGoal(g.id)!.next_run_at! > new Date().toISOString());
  assert.equal(all("SELECT 1 FROM jobs WHERE kind = 'goal.run' AND done_at IS NULL").length, 1);
});

test('missed while off: a daily reminder waits for its next turn, a one-time one still comes and then is done', async () => {
  const daily = await goal({ say: 'Take your medicine', when: { type: 'every', unit: 'day', at: '21:00' } });
  const once = await goal({ say: 'Call Mom', when: { type: 'once', at: `${addDays(today('Asia/Kolkata'), 1)}T18:00` } });
  run('UPDATE goals SET next_run_at = ?', new Date(Date.now() - 5 * 3600_000).toISOString());
  // The one-time moment has passed too.
  run("UPDATE goals SET plan_json = json_set(plan_json, '$.when.at', '2026-01-01T18:00') WHERE id = ?", once.id); due('goal.run');
  await drainJobs(['goal.run']);
  assert.deepEqual(spoken(daily.id), []);
  assert.match(spoken(once.id)[0]!, /^Call Mom \(I'm late with this/);
  assert.equal(getGoal(once.id)!.status, 'done');
});

test('before a date: only what is coming up, and each thing once', async () => {
  const day0 = today('Asia/Kolkata');
  remember(OWNER_ID, [{ kind: 'bill', name: 'Rent', amount: 9000, date: addDays(day0, 2) }, { kind: 'bill', name: 'Water', date: addDays(day0, 20) }]);
  const g = await goal({ say: 'Bills', when: { type: 'before', days: 3, kinds: ['bill'], at: '09:00' } });
  for (let i = 0; i < 2; i++) { run('UPDATE goals SET next_run_at = ?', new Date(Date.now() - 1000).toISOString()); due('goal.run'); await drainJobs(['goal.run']); }
  assert.equal(spoken(g.id).length, 1);
  assert.match(spoken(g.id)[0]!, /^Rent: ₹9,000, due in 2 days/);
});

test('an email starts a job only if it is new', async () => {
  const g = await goal({ when: { type: 'email', from: 'bank' }, title: 'Bank mail', apps: ['gmail'] });
  mails = [{ messageId: 'old', sender: 'bank', subject: 'Old' }];
  due('mail.poll'); await drainJobs(['mail.poll', 'goal.run']);
  assert.equal(spoken(g.id).length, 0, 'what was already there is not news');
  mails = [{ messageId: 'new', sender: 'bank', subject: 'Statement', messageText: 'Your statement is ready' }, ...mails];
  due('mail.poll'); await drainJobs(['mail.poll', 'goal.run']);
  const t = one<{ prompt: string }>("SELECT t.prompt FROM tasks t JOIN goal_links l ON l.ref_id = t.id WHERE l.goal_id = ?", g.id)!;
  assert.match(t.prompt, /Changed: Email from bank: "Statement"/);
  assert.doesNotMatch(t.prompt, /Old/);
});

test('"remind me" becomes a job; a time that has passed does not', async () => {
  route = { ongoing: true };
  plan = { is_goal: true, title: 'Call Mom', say: 'Call Mom', when: { type: 'once', at: `${addDays(today('Asia/Kolkata'), 1)}T18:00` } };
  const t = newTask('remind me to call mom tomorrow at 6', 'whatsapp');
  await runTask(t.id);
  assert.match(JSON.parse(getTask(t.id)!.result_json!).spoken, /"Call Mom", tomorrow at 6:00 PM/);
  assert.equal(listJobs(OWNER_ID).filter((j) => j.group === 'scheduled').length, 1);
  assert.ok(!listJobs(OWNER_ID).some((j) => j.id === t.id), 'the request itself is not listed twice');
  plan = { ...plan, when: { type: 'once', at: '2020-01-01T10:00' } };
  const { planGoal } = await import('../src/goals/index.ts');
  assert.equal(await planGoal('x', getUser(OWNER_ID)!), null);
});

test('a reminder is never promised unless it is booked; "in 20 minutes" is worked out by code', async () => {
  route = { ongoing: false };
  plan = { is_goal: true, title: 'Oven', say: 'Check the oven', when: { type: 'once', in_minutes: 20 } };
  await runTask(newTask('remind me in 20 minutes to check the oven', 'whatsapp').id);
  const g = one<{ next_run_at: string }>('SELECT next_run_at FROM goals')!;
  const minutes = (Date.parse(g.next_run_at) - Date.now()) / 60_000;
  assert.ok(minutes >= 19.4 && minutes <= 20.6, String(minutes));
  run('DELETE FROM goals');
  plan = { ...plan, when: { type: 'once', in_minutes: 1 } };
  await runTask(newTask('remind me in 1 minute to check the oven', 'whatsapp').id);
  const soon = (Date.parse(one<{ next_run_at: string }>('SELECT next_run_at FROM goals')!.next_run_at) - Date.now()) / 1000;
  assert.ok(soon > 0 && soon <= 91, `a minute from now, not two: ${soon} s`);
  plan = { is_goal: false };
  const t = newTask('mujhe kal yaad dilana', 'whatsapp');
  await runTask(t.id);
  assert.equal(getTask(t.id)!.status, 'failed');
  assert.match(JSON.parse(getTask(t.id)!.result_json!).spoken, /nothing is set/);
  assert.equal(prompts.length, 0, 'it never reaches the worker, which could only pretend');
});

test('dates told with the request are saved, and asking to cancel something does not mark it cancelled', async () => {
  const day0 = today('Asia/Kolkata');
  route = { ongoing: true };
  plan = { is_goal: true, title: 'Mom', say: 'Coming up', when: { type: 'before', days: 1, kinds: ['person'] }, save: [{ kind: 'person', name: 'Mom', date: addDays(day0, 1), amount: null }] };
  remember(OWNER_ID, [{ kind: 'person', name: 'Dad', date: addDays(day0, 1) }]);
  await runTask(newTask("mom's birthday is tomorrow, remind me a day before", 'whatsapp').id);
  run('UPDATE goals SET next_run_at = ?', new Date(Date.now() - 1000).toISOString()); due('goal.run'); await drainJobs(['goal.run']);
  assert.match(spoken(one<{ id: string }>('SELECT id FROM goals')!.id).join(), /^Mom's birthday tomorrow \([^)]*\)$/);

  remember(OWNER_ID, [{ kind: 'subscription', name: 'Netflix' }]);
  const mark = [{ name: 'remember', args: { things: [{ kind: 'subscription', name: 'Netflix', happened: 'cancelled' }] } }];
  turns = [mark]; await runTask(newTask('please cancel my Netflix').id);
  assert.equal(recall(OWNER_ID, { search: 'netflix' }).length, 1);
  turns = [mark]; await runTask(newTask('Netflix is cancelled since yesterday').id);
  assert.equal(recall(OWNER_ID, { search: 'netflix' }).length, 0);
});

test('a job can be changed, paused, resumed and stopped, and nothing brings a stopped one back', async () => {
  const g = await goal({ say: 'Take your medicine', when: { type: 'every', unit: 'day', at: '21:00' } });
  plan = { title: 'Medicine', say: 'Take your medicine', when: { type: 'every', unit: 'day', at: ['22:00'] }, each_run: 'x' };
  assert.match((await changeGoal(g.id, 'move it to 10'))!, /every day at 10:00 PM/);
  assert.equal(getGoal(g.id)!.next_run_at!.slice(11, 16), '16:30');
  await jobAction(OWNER_ID, g.id, 'pause');
  assert.equal(getGoal(g.id)!.next_run_at, null);
  await jobAction(OWNER_ID, g.id, 'resume');
  assert.equal(getGoal(g.id)!.next_run_at!.slice(11, 16), '16:30');
  await jobAction(OWNER_ID, g.id, 'stop');
  setGoalStatus(g.id, 'running');
  assert.equal(getGoal(g.id)!.status, 'stopped');
  await assert.rejects(jobAction(OWNER_ID, g.id, 'resume'), /already over/);
  await assert.rejects(jobAction('someone_else', g.id, 'stop'), /no longer exists/);
});

test('stopping a one-off job cancels what it was waiting for', async () => {
  const t = newTask('Email a@acme.example');
  turns = [[mail('a@acme.example', 'more')]];
  await runTask(t.id);
  assert.equal(listJobs(OWNER_ID)[0]!.status, 'Needs your yes');
  await jobAction(OWNER_ID, t.id, 'stop');
  assert.equal(approvalsOf(t.id)[0]!.status, 'cancelled');
  await drainJobs(['task.resume', 'task.run']);
  assert.equal(getTask(t.id)!.status, 'cancelled');
  assert.equal((await jobDetail(OWNER_ID, t.id)).approvals.length, 1);
});

test('a scheduled job may not read email unless it is about email or turned on', async () => {
  const read = [{ name: 'use_app', args: { tool: 'GMAIL_FETCH_EMAILS', arguments: {}, summary: 'x' } }];
  const go = async (request: string) => {
    const g = await createGoal(OWNER_ID, request, GoalPlan.parse({ title: 'Brief', each_run: 'x' }));
    await drainJobs(['goal.run']); turns = [read];
    await runTask(one<{ ref_id: string }>("SELECT ref_id FROM goal_links WHERE goal_id = ? AND kind = 'run'", g.id)!.ref_id);
    return prompts.at(-1)!.at(-1)!.content;
  };
  assert.match(await go('morning summary'), /may not read/);
  assert.doesNotMatch(await go('every morning check my inbox'), /may not read/);
  run(`UPDATE users SET rules_json = '{"read_email":true}'`);
  assert.doesNotMatch(await go('morning summary'), /may not read/);
});

test('new kinds of work leave a recipe, and what was missing is noted', async () => {
  route = {};
  const t = newTask('compare my milk prices', 'whatsapp');
  turns = [[{ name: 'recall', args: {} }], [{ name: 'spending', args: {} }], [{ name: 'remember', args: { things: [{ kind: 'item', name: 'milk' }] } }], [finish()]];
  await runTask(t.id); await drainJobs(['recipe.learn']);
  assert.deepEqual(learnedRecipes(OWNER_ID).map((r) => r.title), ['Compare prices']);
  assert.equal(recall(OWNER_ID)[0]!.name, 'milk');
  const u = newTask('order from Blinkit', 'whatsapp');
  turns = [[finish('I can\'t order there yet.', { missing: 'ordering from Blinkit' })]];
  await runTask(u.id);
  assert.equal(one<{ missing: string }>('SELECT missing FROM gaps')!.missing, 'ordering from Blinkit');
});

let price = 6000, placed = 0;
addStore({
  id: 'shop', name: 'Test Shop', ready: async () => true, search: async () => [{ id: 'milk1', name: 'Milk 1 L', price_cents: price, currency: 'INR', in_stock: true }],
  price: async (_u, items) => ({ items: items.map((i) => ({ ...i, name: 'Milk 1 L', price_cents: price })), fees: [{ label: 'Delivery', cents: 2500 }], total_cents: items.reduce((n, i) => n + i.qty * price, 2500), currency: 'INR', address: 'Home, 12 Park Street', pay_with: 'cash on delivery' }),
  place: async () => { placed++; return { order_id: 'o1' }; },
});
const order = (qty = 2) => [{ name: 'propose_order', args: { store: 'shop', items: [{ id: 'milk1', qty }], summary: 'x' } }];

test('buying always needs a call and a code, stays within the limit, and stops if the price changed', async () => {
  const t = newTask('order milk');
  turns = [order()];
  await runTask(t.id);
  const [a] = approvalsOf(t.id);
  assert.equal(a!.tier, 'high');
  await assert.rejects(decide(a!.id, 'approve', ['whatsapp']), /need the code/);
  await assert.rejects(applyEdit(a!.id, effectiveAction(a!)), /can't be changed/);
  const ok = await decide(a!.id, 'approve', ['voice', 'sms']);
  price = 7000;
  const x = await executeApproval(a!.id, ok.action_hash) as { status: string; error: string };
  assert.equal(x.status, 'failed'); assert.match(x.error, /₹165 instead of ₹145/); assert.equal(placed, 0);
  assert.equal((await placeOrder(OWNER_ID, { ...(effectiveAction(a!).payload as never as object), items: [{ id: 'milk1', name: 'Milk 1 L', qty: 2, price_cents: 7000 }], total_cents: 16500 } as never)).status, 'succeeded');
  assert.equal(placed, 1);
  price = 6000;

  const big = newTask('order lots of milk');
  turns = [order(60), [finish()]];
  await runTask(big.id);
  assert.equal(approvalsOf(big.id).length, 0);
  assert.match(prompts.at(-1)!.at(-1)!.content, /more than your limit of ₹2,000/);
  await assert.rejects(createApproval({ userId: OWNER_ID, summary: 'x', action: effectiveAction(a!), expires_in: 600, options: ['approve'] } as never), /prepared by Agent-O-Phone/);
});

test('rules get stricter by message but looser only with a code', async () => {
  assert.match(await applyControls(OWNER_ID, [{ do: 'limit', amount: 500 }, { do: 'never', text: 'never email my boss' }], 'whatsapp'), /₹500 per order.*Noted as a rule/);
  assert.match(await applyControls(OWNER_ID, [{ do: 'limit', amount: 9000 }], 'whatsapp'), /needs a code/);
  assert.equal(rulesOf(getUser(OWNER_ID)!).spend_limit.cents, 50_000);
  const app = await buildApp();
  const put = (payload: object) => app.inject({ method: 'PUT', url: '/api/rules', payload });
  assert.equal((await put({ spend_limit: { cents: 900_000, currency: 'INR' } })).statusCode, 401);
  assert.equal((await put({ never: [] })).statusCode, 401);
  assert.equal((await put({ spend_limit: { cents: 40_000, currency: 'INR' } })).statusCode, 200);
  assert.equal(rulesOf(getUser(OWNER_ID)!).never.length, 1);
  for (const url of ['/api/jobs', '/api/knows']) assert.equal((await app.inject({ url })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/jobs/nope' })).statusCode, 404);
  await app.close();
});
