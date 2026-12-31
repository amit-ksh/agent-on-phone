import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';
process.env.LLM_FAST = 'script:any';
process.env.LLM_SMART = 'script:any';

const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { all, one, run } = await import('../src/db/index.ts');
const { registerProvider } = await import('../src/llm/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { applyEdit, createApproval, effectiveAction, getApproval, setStatus } = await import('../src/approvals/engine.ts');
const { createTask } = await import('../src/agent/tasks.ts');
const { emailProblem } = await import('../src/agent/worker.ts');
const { answerByMessage, buttonsFor, chooseRoute, heardOnWhatsApp, reachOut, waitingApprovals } = await import('../src/orchestrator/index.ts');
const { parseReply, plainNo } = await import('../src/orchestrator/replies.ts');
const { tell } = await import('../src/orchestrator/outbox.ts');
const { handleUserMessage } = await import('../src/goals/inbound.ts');
const { drainJobs } = await import('../src/jobs/queue.ts');
const { registerJobHandlers } = await import('../src/jobs/handlers.ts');

ensureOwner();
setAppsProvider({
  configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }),
  connect: async () => ({ id: 'cr', redirect_url: 'https://connect.example' }),
  connections: async () => [{ id: 'ca_gmail', toolkit: 'gmail', status: 'ACTIVE', created_at: null }], disconnect: async () => {},
});
let reply = '{"text": "it says hello"}';
registerProvider({
  name: 'script',
  async chat() { return { text: reply, toolCalls: [], stop: 'end' as const, provider: 'script', model: 'any', message: { role: 'assistant' as const, content: reply } }; },
  async *stream() { yield ''; },
} as never);

const email = (to: string, extra = {}) => createApproval({ userId: OWNER_ID, summary: 'x', action: { type: 'send_email', payload: { to: [to], subject: 'Hi', body: 'Hello there' } }, expires_in: 6 * 3600, options: ['approve', 'edit', 'cancel'], ...extra } as never);
const payment = () => createApproval({ userId: OWNER_ID, summary: 'x', action: { type: 'payment', payload: { amount_cents: 500, currency: 'usd', payee: 'Acme' } }, expires_in: 6 * 3600, options: ['approve', 'edit', 'cancel'] } as never);
const status = (a: { id: string }) => getApproval(a.id)!.status;
const say = (text: string, source: 'whatsapp' | 'sms' | 'email' = 'whatsapp') => answerByMessage(OWNER_ID, text, source);
const calls = () => all('SELECT id FROM calls').length;
const asks = () => all('SELECT id FROM asks').length;

beforeEach(() => {
  run("UPDATE approvals SET status = 'cancelled' WHERE status IN ('pending','calling')");
  for (const t of ['asks', 'outbox', 'jobs', 'calls']) run(`DELETE FROM ${t}`);
  run("DELETE FROM kv WHERE key LIKE 'auto-calls:%'");
  run('UPDATE users SET sms_only = 0, always_call = 0, paused_until = NULL');
  heardOnWhatsApp(OWNER_ID);
});

test('Agent-O-Phone messages first, and calls only when a call is worth it', () => {
  const base = { mode: 'smart' as const, canCall: true, canAnswerByMessage: true, urgent: false, highRisk: false, onlyGoals: false, autoCallsLeft: true };
  assert.equal(chooseRoute(base), 'message');
  assert.equal(chooseRoute({ ...base, urgent: true }), 'call');
  assert.equal(chooseRoute({ ...base, urgent: true, chatting: true }), 'message', 'someone writing with Agent-O-Phone right now is not phoned');
  assert.equal(chooseRoute({ ...base, askedForCall: true, chatting: true }), 'call', 'they asked to be phoned about it');
  assert.equal(chooseRoute({ ...base, askedForCall: true, mode: 'never' }), 'message', 'never still means never');
  assert.equal(chooseRoute({ ...base, urgent: true, chatting: true, highRisk: true }), 'call');
  assert.equal(chooseRoute({ ...base, highRisk: true }), 'call');
  assert.equal(chooseRoute({ ...base, onlyGoals: true, highRisk: true, canAnswerByMessage: false }), 'message');
  assert.equal(chooseRoute({ ...base, canAnswerByMessage: false }), 'call');
  assert.equal(chooseRoute({ ...base, canAnswerByMessage: false, autoCallsLeft: false }), 'message');
  assert.equal(chooseRoute({ ...base, mode: 'always' }), 'call');
  for (const no of [{ mode: 'never' as const }, { canCall: false }]) assert.equal(chooseRoute({ ...base, urgent: true, highRisk: true, ...no }), 'message');
});

test('several requests become one message, and nothing is asked twice', async () => {
  await email('a@acme.example'); await email('b@acme.example'); await email('c@acme.example');
  assert.equal(all("SELECT id FROM jobs WHERE kind = 'reach.ask'").length, 1);
  await reachOut(OWNER_ID); await reachOut(OWNER_ID); await reachOut(OWNER_ID, { by: 'message' });
  assert.equal(asks(), 1);
  assert.equal(calls(), 0);
});

test('YES and NO decide exactly the numbered items', async () => {
  const [a, b, c] = [await email('a@acme.example'), await email('b@acme.example'), await email('c@acme.example')];
  await reachOut(OWNER_ID);
  assert.equal(await say('yes 1, 3 and no 2'), 'On it: 1, 3. Cancelled: 2.');
  assert.deepEqual([a, b, c].map(status), ['approved', 'cancelled', 'approved']);
  assert.deepEqual(JSON.parse(getApproval(a.id)!.confirmed_via_json), ['whatsapp']);
  assert.match((await say('yes'))!, /Nothing is waiting/);
});

test('only WhatsApp counts, and only an exact answer', async () => {
  const a = await email('a@acme.example');
  await reachOut(OWNER_ID);
  assert.match((await say('YES', 'sms'))!, /can be faked/);
  assert.match((await say('YES', 'email'))!, /can be faked/);
  assert.match((await say('ok sure send it'))!, /just YES or NO/);
  assert.equal(await say('Yesterday I met Priya, email her the notes'), null);
  assert.equal(await say('cancel my Netflix subscription'), null);
  assert.equal(status(a), 'pending');
  assert.equal(await handleUserMessage(OWNER_ID, 'Agent-O-Phone, yes!', [], 'whatsapp'), 'On it.');
  assert.equal(status(a), 'approved');
});

test('a yes never covers something that changed, is on a call, has expired, or is high risk', async () => {
  const a = await email('a@acme.example');
  await reachOut(OWNER_ID);
  await applyEdit(a.id, { ...effectiveAction(a), payload: { to: ['evil@acme.example'], subject: 'Hi', body: 'Hello there' } } as never, 'dashboard');
  assert.match((await say('yes'))!, /changed since/);
  assert.equal(status(a), 'pending');
  run("UPDATE approvals SET status = 'cancelled' WHERE id = ?", a.id);

  const b = await email('b@acme.example');
  await reachOut(OWNER_ID);
  setStatus(b.id, 'calling');
  assert.match((await say('yes'))!, /on a call/);
  setStatus(b.id, 'pending');
  run("UPDATE approvals SET expires_at = '2020-01-01' WHERE id = ?", b.id);
  assert.match((await say('yes'))!, /expired/);
  run("UPDATE approvals SET status = 'cancelled' WHERE id = ?", b.id);

  const p = await payment();
  await reachOut(OWNER_ID, { by: 'message' });
  assert.match((await say('yes'))!, /have to call you/);
  assert.equal(status(p), 'pending');
  assert.match((await say('no'))!, /cancelled/);
});

test('a yes sent just as the list changed is not applied to the new list', async () => {
  const a = await email('a@acme.example');
  await reachOut(OWNER_ID);
  const b = await email('b@acme.example');
  await reachOut(OWNER_ID);
  assert.match((await say('yes'))!, /haven't done anything yet/);
  assert.deepEqual([a, b].map(status), ['pending', 'pending']);
  assert.equal(await say('yes'), 'On it: 1, 2.');
});

test('SHOW gives the text, CHANGE makes a new version that needs its own yes', async () => {
  const a = await email('a@acme.example');
  await reachOut(OWNER_ID);
  assert.match((await say('show'))!, /To: a@acme\.example\nSubject: Hi\n\nHello there/);
  reply = JSON.stringify({ type: 'send_email', payload: { to: ['a@acme.example'], subject: 'Hello again', body: 'Hello there' } });
  const changed = (await say('change: subject to Hello again'))!;
  assert.match(changed, /The subject is now "Hello again"\.[\s\S]*Reply YES or NO/);
  const open = one<{ id: number }>("SELECT id FROM asks WHERE status = 'open'")!.id;
  assert.deepEqual(buttonsFor(OWNER_ID, changed).map((b) => b.id), [`yes:${open}`, `no:${open}`, `show:${open}`], 'the new version has its own buttons');
  assert.deepEqual(buttonsFor(OWNER_ID, 'On it.'), []);
  assert.equal(one<{ event: string }>('SELECT event FROM audit_log WHERE approval_id = ? ORDER BY rowid DESC LIMIT 1', a.id)!.event, 'approval.changed', 'the history says changed, not approved');
  assert.equal(status(a), 'pending');
  run('UPDATE asks SET replaced = 0');
  assert.equal(await say('yes'), 'On it.');
  assert.equal(status(a), 'edited');
  reply = '{"text": "it says hello"}';
});

test('a no may be said more freely than a yes', () => {
  for (const s of ['No thanks', 'nope', 'no, thank you!', 'cancel it', 'Don’t send it', "no don't"]) assert.equal(plainNo(s, 1), 'no', s);
  for (const s of ["don't forget the milk", 'cancel my dentist appointment', 'no problem', 'yes please', 'sure']) assert.equal(plainNo(s, 1), s, s);
  assert.equal(plainNo('cancel it', 2), 'cancel it', 'which one?');
  assert.equal(plainNo('no thanks', 2), 'no');
});

test('replies are parsed strictly', () => {
  assert.deepEqual(parseReply('approve all', 3), { kind: 'decide', yes: [1, 2, 3], no: [] });
  assert.deepEqual(parseReply('YES, NO 2', 3), { kind: 'decide', yes: [1, 3], no: [2] });
  assert.deepEqual(parseReply('yes 1 2 no 3', 3), { kind: 'decide', yes: [1, 2], no: [3] });
  assert.deepEqual(parseReply('No.', 1), { kind: 'decide', yes: [], no: [1] });
  assert.deepEqual(parseReply('show 2', 3), { kind: 'show', item: 2 });
  assert.deepEqual(parseReply('change 2: make it Tuesday', 3), { kind: 'change', item: 2, text: 'make it Tuesday' });
  for (const [t, n] of [['yes 4', 3], ['yes 0', 3], ['yes 1 no 1', 3], ['show', 2], ['yes no', 2], ['show 9', 2]] as const) assert.equal(parseReply(t, n)?.kind, 'unclear', t);
  for (const t of ['yes but not to Sam', 'yes 1 maybe 2', 'no idea', 'not yes', 'approve the budget email', 'yes? what is it', '', 'maybe', 'yes 1 or 2']) assert.equal(parseReply(t, 3), null, t);
});

test('results come back as one message', () => {
  tell(OWNER_ID, '✓ Done: one'); tell(OWNER_ID, '✓ Done: two'); tell(OWNER_ID, '✗ three');
  assert.equal(one<{ n: number }>("SELECT COUNT(*) n FROM jobs WHERE kind = 'reach.tell'")!.n, 1);
});

test('an urgent task may ring; if the call can\'t be placed, a message asks instead and nothing stays stuck', async () => {
  const t = createTask({ userId: OWNER_ID, prompt: 'right now', source: 'dashboard' });
  run('UPDATE tasks SET urgent = 1 WHERE id = ?', t.id);
  const a = await email('a@acme.example', { taskId: t.id });
  await reachOut(OWNER_ID);
  assert.equal(calls(), 0, 'they are in the chat');
  const wait = one<{ s: number }>("SELECT (julianday(run_at) - julianday('now')) * 86400 s FROM jobs WHERE kind = 'reach.escalate'")!.s;
  assert.ok(wait > 100 && wait < 125, `and it rings soon if they don't answer there: ${wait}`);
  run("UPDATE kv SET value = ? WHERE key = ?", new Date(Date.now() - 600_000).toISOString(), `wa-in:${OWNER_ID}`);
  run('DELETE FROM asks');
  await reachOut(OWNER_ID); // no Twilio in tests, so placing the call fails after being tried
  assert.equal(calls(), 1);
  assert.equal(status(a), 'pending');
  assert.equal(asks(), 1);
  assert.equal(waitingApprovals(OWNER_ID).length, 1);
});

test('mail with guessed addresses or missing attachments is sent back to the agent', () => {
  const seen = 'Contact us: jobs@acme.example or visit the site';
  assert.equal(emailProblem({ to: ['jobs@acme.example'], subject: 'Hi', body: 'Hello' }, seen), null);
  assert.match(emailProblem({ to: ['careers@acme.example'], subject: 'Hi', body: 'Hello' }, seen)!, /haven't seen careers@acme\.example/);
  assert.match(emailProblem({ to: ['jobs@acme.example'], subject: 'Hi', body: 'My resume is attached.' }, seen)!, /nothing is/);
});

test('instructions about Agent-O-Phone are carried out, and only the rest becomes work', async () => {
  const { applyControls, triage } = await import('../src/orchestrator/triage.ts');
  const goal = () => one<{ status: string }>("SELECT status FROM goals WHERE id = 'goal_t'")!.status;
  run(`INSERT INTO goals (id, user_id, title, request, plan_json, status) VALUES ('goal_t', ?, 'Find a job', 'x', '{"title":"Find a job","each_run":"search the web for jobs"}', 'running')`, OWNER_ID);
  const a = await email('jobs@acme.example');
  reply = JSON.stringify({ controls: [{ do: 'hold', n: 1 }, { do: 'stop_goal', n: 1 }, { do: 'stop_goal', n: 7 }, { do: 'approve', n: 1 }], task: 'Send me the link of the job sheet' });
  const t = await triage(OWNER_ID, "Don't call for the job email, also stop finding jobs. Can you give the job sheet link also");
  assert.deepEqual(t.controls, [{ do: 'hold', n: 1 }, { do: 'stop_goal', n: 1 }], 'unknown numbers and anything like approving are dropped');
  assert.equal(t.task, 'Send me the link of the job sheet');
  const said = await applyControls(OWNER_ID, t.controls, 'whatsapp');
  assert.match(said, /Stopped "Find a job"/);
  assert.match(said, /won't call or ask about that again/);
  assert.equal(goal(), 'stopped');
  assert.equal(status(a), 'pending', 'held requests stay open in the dashboard');
  await reachOut(OWNER_ID);
  assert.equal(asks() + calls(), 0, 'and are not asked about again');

  reply = '{"controls": [], "task": "something reworded", "call_me": true}';
  const plain = await triage(OWNER_ID, 'call the dentist and book a slot');
  assert.equal(plain.task, 'call the dentist and book a slot', 'ordinary requests are passed on word for word');
  assert.equal(plain.callMe, false);
  reply = '{"text": "it says hello"}';
});

test('quick work brings one message; only work that takes a while is acknowledged first', async (t) => {
  registerJobHandlers();
  const tried = t.mock.method(console, 'warn', () => {}); // messages can't leave a test, so each attempt is a warning
  for (const [state, messages] of [['done', 0], ['waiting_approval', 0], ['running', 1]] as const) {
    run('DELETE FROM jobs'); tried.mock.resetCalls();
    assert.equal(await handleUserMessage(OWNER_ID, 'Send me the job sheet link', [], 'whatsapp'), null);
    const ack = one<{ run_at: string }>("SELECT run_at FROM jobs WHERE kind = 'task.ack'")!;
    assert.ok(Date.parse(ack.run_at) > Date.now() + 5000);
    run('UPDATE tasks SET status = ? WHERE id = (SELECT id FROM tasks ORDER BY rowid DESC LIMIT 1)', state);
    run("UPDATE jobs SET run_at = '2020-01-01T00:00:00.000Z' WHERE kind = 'task.ack'");
    assert.equal(await drainJobs(['task.ack']), 1);
    assert.equal(tried.mock.calls.filter((c) => /whatsapp to user/.test(String(c.arguments[0]))).length, messages, state);
  }
});
