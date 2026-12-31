import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.LLM_FAST = 'script:any';
process.env.LLM_SMART = 'script:any';

const { ensureOwner, getUser, OWNER_ID } = await import('../src/core/users.ts');
const { all, one, run } = await import('../src/db/index.ts');
const { appsNamed, chooseApp, suggestApps } = await import('../src/integrations/choose.ts');
const { offerConnect, registerConnectJobs, switchApp } = await import('../src/integrations/connect.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { forgetConnections } = await import('../src/integrations/tools.ts');
const { registerProvider } = await import('../src/llm/index.ts');
const { drainJobs } = await import('../src/jobs/queue.ts');
const { createTask, getTask, setTaskStatus } = await import('../src/agent/tasks.ts');
const { runTask } = await import('../src/agent/worker.ts');
const { advanceSetupForUser, createGoal, getGoal, planOf, registerGoalJobs } = await import('../src/goals/index.ts');
const { handleUserMessage } = await import('../src/goals/inbound.ts');

ensureOwner();
registerConnectJobs();
registerGoalJobs();
let connected: string[] = [];
setAppsProvider({
  configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }),
  connect: async () => ({ id: 'cr', redirect_url: 'https://connect.example' }), connections: async () => connected.map((toolkit) => ({ id: toolkit, toolkit, status: 'ACTIVE', created_at: null })), disconnect: async () => {},
});
const have = (...a: string[]) => { connected = a; forgetConnections(OWNER_ID); };

let tool: { name: string; args: object } | null = null;
let heard = '';
registerProvider({
  name: 'script', async *stream() { yield ''; },
  async chat(_m: string, messages: Array<{ role: string; content: string }>) {
    const last = messages.at(-1)!;
    if (last.role === 'tool') { heard = last.content; tool = { name: 'finish', args: { spoken: 'Done.' } }; }
    const calls = tool && !messages[0]!.content.includes('You route requests') ? [{ id: 'c1', name: tool.name, args: tool.args }] : [];
    return { text: '{}', toolCalls: calls, stop: calls.length ? 'tools' as const : 'end' as const, provider: 'script', model: 'any', message: { role: 'assistant' as const, content: '{}', toolCalls: calls } };
  },
} as never);

const user = () => getUser(OWNER_ID)!;
const email = (e: string | null) => run('UPDATE users SET email = ? WHERE id = ?', e, OWNER_ID);
const links = () => all<{ toolkit: string }>("SELECT toolkit FROM connect_links WHERE status != 'expired' ORDER BY rowid").map((l) => l.toolkit);
const pick = (app: string, said = '', ...c: string[]) => chooseApp(user(), app, { connected: c, said });
beforeEach(() => { for (const t of ['connect_links', 'jobs', 'goals', 'records', 'chat']) run(`DELETE FROM ${t}`); email(null); have(); });

test('an app that is connected and does the same job is used, never a second one', () => {
  assert.deepEqual(pick('googlecalendar', 'am I free on Friday?', 'outlook'), { use: 'outlook' });
  assert.deepEqual(pick('gmail', 'find the invoice', 'outlook'), { use: 'outlook' });
  assert.deepEqual(pick('outlook', 'is there a meeting tomorrow?', 'googlecalendar'), { use: 'googlecalendar' });
  assert.deepEqual(pick('zoom', 'set up a video call with Sam', 'googlecalendar'), { use: 'googlecalendar' });
  assert.deepEqual(pick('googledocs', 'write this up', 'notion'), { use: 'notion' });
});

test('no app is asked for what Agent-O-Phone does itself, unless they use that app', () => {
  for (const a of ['todoist', 'trello', 'notion']) assert.deepEqual(pick(a, 'add milk to my list'), { own: true });
  assert.deepEqual(pick('todoist', 'add milk to my Todoist'), { ask: ['todoist'] });
  assert.deepEqual(pick('zoom', 'set up a Zoom call'), { ask: ['zoom'] });
  assert.deepEqual(pick('outlook', 'send it from my Outlook', 'gmail'), { ask: ['outlook'] }); // named, so that one
  assert.deepEqual(chooseApp(user(), 'trello', { connected: [], said: 'ट्रेलो में कार्ड बनाओ', exact: true }), { ask: ['trello'] });
});

test('the guess follows what they have, and both are offered when nothing tells', () => {
  assert.deepEqual(pick('gmail'), { ask: ['gmail', 'outlook'] });
  assert.deepEqual(pick('googlecalendar', '', 'googledrive'), { ask: ['googlecalendar'] });
  email('sam@gmail.com'); assert.deepEqual(pick('outlook', 'write to Priya'), { ask: ['gmail'] });
  email('sam@hotmail.co.uk'); assert.deepEqual(pick('googlecalendar'), { ask: ['outlook'] });
  email('sam@acme.com');
  run("INSERT INTO records (id, user_id, kind, name, key, details_json, source) VALUES ('r1', ?, 'fact', 'I use Outlook at work', 'mail', '{}', 'user')", OWNER_ID);
  assert.deepEqual(pick('gmail'), { ask: ['outlook'] });
  // Someone else's address says nothing about the user.
  run('DELETE FROM records');
  run("INSERT INTO records (id, user_id, kind, name, key, details_json, source) VALUES ('r2', ?, 'person', 'Priya', 'priya', '{\"email\":\"priya@gmail.com\"}', 'user')", OWNER_ID);
  assert.deepEqual(pick('gmail'), { ask: ['gmail', 'outlook'] });
});

test('the dashboard suggests two at most, and nothing once email and calendar work', () => {
  const s = (...c: string[]) => suggestApps(user(), c).map((x) => x.toolkit);
  assert.deepEqual(s(), ['gmail', 'outlook']);
  assert.deepEqual(s('gmail'), ['googlecalendar']);
  assert.deepEqual(s('outlook'), []);
  assert.deepEqual(s('gmail', 'googlecalendar'), []);
  email('sam@outlook.com'); assert.deepEqual(s(), ['outlook']);
  email('sam@gmail.com'); assert.deepEqual(s(), ['gmail', 'googlecalendar']);
});

test('a task asks once with both links, and carries on with whichever is connected', async () => {
  tool = { name: 'connect_app', args: { app: 'googlecalendar' } };
  const t = createTask({ userId: OWNER_ID, prompt: 'Am I free on Friday?', source: 'mcp' });
  await runTask(t.id);
  assert.equal(getTask(t.id)!.status, 'waiting_connection');
  assert.deepEqual(links(), ['googlecalendar', 'outlook']);
  await offerConnect(OWNER_ID, ['googlecalendar', 'outlook'], t.id);
  assert.equal(links().length, 2);
  // Another task that needs a calendar uses the one they signed in to.
  have('outlook');
  tool = { name: 'connect_app', args: { app: 'googlecalendar' } };
  const again = createTask({ userId: OWNER_ID, prompt: 'And on Monday?', source: 'mcp' });
  await runTask(again.id);
  assert.match(heard, /Outlook is connected and does this too/);
  assert.equal(getTask(again.id)!.status, 'done');
});

test('a list needs no app', async () => {
  tool = { name: 'connect_app', args: { app: 'todoist' } };
  await runTask(createTask({ userId: OWNER_ID, prompt: 'Add milk to my list', source: 'mcp' }).id);
  assert.match(heard, /You keep lists/);
  assert.deepEqual(links(), []);
});

test('"I use Outlook" switches to that link, and nothing else is read as that', async () => {
  email('sam@gmail.com');
  const t = createTask({ userId: OWNER_ID, prompt: 'Email Priya', source: 'whatsapp' });
  setTaskStatus(t.id, 'waiting_connection');
  assert.equal(await switchApp(OWNER_ID, 'I use Outlook'), false); // Agent-O-Phone didn't ask for anything
  await offerConnect(OWNER_ID, 'gmail', t.id);
  for (const no of ["I don't use Outlook", 'find the invoice in Outlook', 'I use Slack', 'Outlook and Gmail', 'add milk']) assert.equal(await switchApp(OWNER_ID, no), false, no);
  assert.equal(await handleUserMessage(OWNER_ID, 'No, I use Outlook instead', [], 'whatsapp'), null);
  assert.equal(one<{ task_id: string }>("SELECT task_id FROM connect_links WHERE toolkit = 'outlook'")!.task_id, t.id);
  assert.deepEqual(appsNamed('my hotmail account'), ['outlook']);
});

test('a job uses what is connected, and one that waits for an app does not swallow other messages', async () => {
  const plan = { title: 'Weekly summary', apps: ['googlecalendar', 'todoist'], when: { type: 'every', unit: 'week', at: ['09:00'], days: ['mon'] }, each_run: 'Summarise the week' };
  const g = await createGoal(OWNER_ID, 'Every Monday send me my week', plan as never);
  assert.equal(getGoal(g.id)!.status, 'setting_up');
  assert.deepEqual(links(), ['googlecalendar', 'outlook']); // no to-do app
  tool = null;
  assert.equal(await handleUserMessage(OWNER_ID, 'add milk to my list', [], 'whatsapp'), null);
  assert.ok(one("SELECT 1 FROM tasks WHERE prompt = 'add milk to my list'"));
  have('outlook');
  await advanceSetupForUser(OWNER_ID);
  assert.equal(getGoal(g.id)!.status, 'running');
  assert.deepEqual(planOf(getGoal(g.id)!).apps, ['outlook']);
});

test('a task nobody connected an app for ends after two days, so it cannot surprise anyone later', async () => {
  const t = createTask({ userId: OWNER_ID, prompt: 'Tell my boss I am late today', source: 'whatsapp' });
  setTaskStatus(t.id, 'waiting_connection');
  await offerConnect(OWNER_ID, ['gmail', 'outlook'], t.id);
  run("UPDATE jobs SET run_at = '2020-01-01' WHERE kind = 'connect.waited'");
  await drainJobs(['connect.waited']);
  assert.equal(getTask(t.id)!.status, 'failed');
  assert.match(getTask(t.id)!.result_json!, /because Gmail or Outlook wasn't connected/);
});
