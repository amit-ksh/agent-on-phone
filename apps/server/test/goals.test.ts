import { test, before } from 'node:test';
import assert from 'node:assert/strict';

// Test mode before any server module loads; both LLM tiers use the scripted provider below.
process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';
process.env.LLM_FAST = 'script:any';
process.env.LLM_SMART = 'script:any';

const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { all, one, run } = await import('../src/db/index.ts');
const { registerProvider } = await import('../src/llm/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { createTask } = await import('../src/agent/tasks.ts');
const { runTask } = await import('../src/agent/worker.ts');
const { registerGoalJobs, getGoal, goalCommand, pendingReviews } = await import('../src/goals/index.ts');
const { handleUserMessage } = await import('../src/goals/inbound.ts');
const { drainJobs } = await import('../src/jobs/queue.ts');
type Msg = import('../src/llm/types.ts').Msg;

setAppsProvider({
  configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }),
  connect: async () => ({ id: 'cr', redirect_url: 'https://connect.example' }),
  connections: async () => [{ id: 'ca_gmail', toolkit: 'gmail', status: 'ACTIVE', created_at: null }], disconnect: async () => {},
});

/** A stand-in model: answers each kind of prompt Agent-O-Phone sends with a fixed, realistic reply. */
let emailsDrafted = 0;
const json = (o: unknown) => ({ text: JSON.stringify(o), toolCalls: [], stop: 'end' as const, provider: 'script', model: 'any', message: { role: 'assistant' as const, content: JSON.stringify(o) } });
registerProvider({
  name: 'script',
  async chat(_model, messages: Msg[], opts) {
    const system = messages.find((m) => m.role === 'system')?.content ?? '';
    const user = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    if (system.startsWith('You route requests')) return json({ ongoing: /job/i.test(user) });
    if (system.startsWith('You plan work for Agent-O-Phone')) return json({
      is_goal: true, title: 'Find a backend job', cadence: 'daily',
      needs: [{ key: 'resume', question: 'Please send your resume.', file: true }, { key: 'roles', question: 'Which roles and locations?' }],
      apps: ['gmail'], each_run: 'Search new backend openings that match, draft a short tailored email to the hiring contact for each.', max_actions_per_run: 2,
    });
    if (system.startsWith("Map the user's reply")) return json({ roles: 'Backend engineer, remote' });
    // A goal run: draft emails until the limit, then finish with notes.
    if (opts.tools?.length) {
      const toolTurns = messages.filter((m) => m.role === 'tool').length;
      if (toolTurns < 3 && emailsDrafted < 3) {
        emailsDrafted++;
        const call = { id: `c${emailsDrafted}`, name: 'propose_email', args: { to: [`jobs${emailsDrafted}@acme.example`], subject: 'Backend engineer', body: 'Hello, I would like to apply.', summary: `Apply to opening ${emailsDrafted}` } };
        return { text: '', toolCalls: [call], stop: 'tool_use' as const, provider: 'script', model: 'any', message: { role: 'assistant' as const, content: '', toolCalls: [call] } };
      }
      const fin = { id: 'f', name: 'finish', args: { spoken: 'Found 3 openings and drafted 2 applications.', details: 'list', notes: ['Applied: Acme backend (https://acme.example/jobs/1)', 'Applied: Beta backend (https://beta.example/jobs/2)'] } };
      return { text: '', toolCalls: [fin], stop: 'tool_use' as const, provider: 'script', model: 'any', message: { role: 'assistant' as const, content: '', toolCalls: [fin] } };
    }
    return json({});
  },
  async *stream() { yield 'ok'; },
});

before(() => { ensureOwner(); registerGoalJobs(); });

const goalId = () => one<{ id: string }>('SELECT id FROM goals ORDER BY created_at DESC LIMIT 1')!.id;

test('a one-off request stays a task; an ongoing one becomes a goal that asks for what it needs', async () => {
  const t1 = createTask({ userId: OWNER_ID, prompt: 'What time does the Louvre open?', source: 'dashboard' });
  run("UPDATE tasks SET status = 'cancelled' WHERE id = ?", t1.id); // only the classification matters here
  const t = createTask({ userId: OWNER_ID, prompt: 'Help me get a new backend job; keep applying until I say stop. Contacts: jobs1@acme.example, jobs2@acme.example, jobs3@acme.example', source: 'whatsapp' });
  await runTask(t.id);
  const g = getGoal(goalId())!;
  assert.equal(g.title, 'Find a backend job');
  assert.equal(g.status, 'setting_up');
  assert.match(g.last_asked ?? '', /resume/);
  assert.equal(one<{ status: string }>('SELECT status FROM tasks WHERE id = ?', t.id)!.status, 'done');
});

test('answering on WhatsApp (text plus a resume file) completes setup and starts the goal', async () => {
  const reply = await handleUserMessage(OWNER_ID, 'Backend engineer, remote', [{ name: 'resume.pdf', text: 'Sam Rivera, 6 years of Go and Postgres' }], 'whatsapp');
  assert.equal(reply, null); // setup sends its own "all set" message
  const g = getGoal(goalId())!;
  assert.equal(g.status, 'running');
  assert.match(JSON.parse(g.answers_json).resume, /Postgres/);
  assert.equal(JSON.parse(g.answers_json).roles, 'Backend engineer, remote');
});

test('a run prepares actions up to its limit, never rings, and remembers what it did', async () => {
  await drainJobs(['goal.run']);
  const runTaskId = one<{ ref_id: string }>("SELECT ref_id FROM goal_links WHERE kind = 'run' ORDER BY created_at DESC LIMIT 1")!.ref_id;
  await runTask(runTaskId);
  assert.equal(pendingReviews(OWNER_ID).length, 2, 'limit of 2 per run');
  assert.equal(all("SELECT id FROM jobs WHERE kind = 'approval.call' AND done_at IS NULL").length, 0, 'no per-item calls');
  assert.equal(all("SELECT id FROM jobs WHERE kind LIKE 'reach.%' AND done_at IS NULL").length, 0, 'nothing else booked');
  assert.equal(JSON.parse(one<{ items_json: string }>('SELECT items_json FROM asks ORDER BY id DESC LIMIT 1')!.items_json).length, 2, 'one message asks about both');
  assert.match(getGoal(goalId())!.memory_json, /Acme backend/);
  assert.ok(getGoal(goalId())!.next_run_at! > new Date().toISOString(), 'next run scheduled');
});

test('STOP by message stops the goal, and STATUS lists it', () => {
  assert.match(goalCommand(OWNER_ID, 'status')!, /Find a backend job: running/);
  assert.match(goalCommand(OWNER_ID, 'STOP backend')!, /Stopped "Find a backend job"/);
  assert.equal(getGoal(goalId())!.status, 'stopped');
  assert.equal(all("SELECT key FROM kv WHERE key LIKE 'held:%'").length, 2, 'its leftovers are no longer asked about');
  assert.equal(goalCommand(OWNER_ID, 'Stop by the store for milk'), null);
});
