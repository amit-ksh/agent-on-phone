import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';
process.env.USER_DAILY_TASKS = '4';

const { ensureOwner, getUser, OWNER_ID } = await import('../src/core/users.ts');
const { all, now, one, run } = await import('../src/db/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { createApproval, getApproval } = await import('../src/approvals/engine.ts');
const { createTask, taskEvent } = await import('../src/agent/tasks.ts');
const { createAgentWithKey, authenticateKey } = await import('../src/core/apikeys.ts');
const { confirmSignIn, startSignIn } = await import('../src/core/session.ts');
const { changeEmail, pendingEmail } = await import('../src/core/email.ts');
const { confirmPhoneChange, startPhoneChange } = await import('../src/approvals/phone.ts');
const { remember } = await import('../src/memory/index.ts');
const { saveFile } = await import('../src/files/store.ts');
const { emailUser } = await import('../src/notify/index.ts');
const { recordCall, appendTranscript } = await import('../src/voice/calls.ts');
const { enqueue, nextJob } = await import('../src/jobs/queue.ts');
const { ownerOf } = await import('../src/routes/dashboard.ts');
const { emailProblem } = await import('../src/abilities/index.ts');
const { senderOf } = await import('../src/routes/webhooks.ts');
const { buildApp } = await import('../src/index.ts');

ensureOwner();
setAppsProvider({
  configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }),
  connect: async () => ({ id: 'cr', redirect_url: 'https://connect.example' }),
  connections: async (u: string) => [{ id: `ca_${u}`, toolkit: 'gmail', status: 'ACTIVE', created_at: null }], disconnect: async (u: string, id: string) => { if (id !== `ca_${u}`) throw new Error('connection not found'); },
});
const app = await buildApp();

const person = (id: string, name: string, phone: string) => run('INSERT INTO users (id, name, phone, phone_verified_at) VALUES (?,?,?,?)', id, name, phone, now());
person('usr_ann', 'Ann', '+15550000002');
person('usr_ben', 'Ben', '+15550000003');

/** Signs in the way the browser does, and returns the cookie. */
async function signIn(phone: string) {
  let code = '';
  run("DELETE FROM kv WHERE key LIKE 'signin%'");
  startSignIn(phone, 'message', async (_u, _p, c) => { code = c; });
  const r = await app.inject({ method: 'POST', url: '/api/signin/confirm', payload: { phone, code } });
  assert.equal(r.statusCode, 200, r.body);
  const set = String(r.headers['set-cookie']);
  assert.match(set, /HttpOnly; SameSite=Lax/);
  return set.split(';')[0]!;
}

/** Ben's things all contain this word, so any leak is easy to see. */
const SECRET = 'zebrasecret';
const seed = async () => {
  const task = createTask({ userId: 'usr_ben', prompt: `Task ${SECRET}`, source: 'dashboard' });
  taskEvent(task.id, 'tool', `Step ${SECRET}`);
  const approval = await createApproval({ userId: 'usr_ben', taskId: task.id, summary: `Mail ${SECRET}`, action: { type: 'send_email', payload: { to: ['x@y.example'], subject: SECRET, body: SECRET } }, expires_in: 3600, options: ['approve', 'edit', 'cancel'] } as never);
  const agent = createAgentWithKey('usr_ben', `Agent ${SECRET}`);
  const file = saveFile({ userId: 'usr_ben', name: `${SECRET}.txt`, mime: 'text/plain', bytes: new TextEncoder().encode(SECRET), text: SECRET, source: 'dashboard' });
  remember('usr_ben', [{ kind: 'item', name: `Tea ${SECRET}` }] as never, 'you');
  const call = recordCall({ direction: 'inbound', purpose: 'intake', userId: 'usr_ben' });
  appendTranscript(call, 'user', SECRET);
  run("INSERT INTO goals (id, user_id, title, request, plan_json, status) VALUES ('goal_ben','usr_ben',?,?,?,'running')", SECRET, SECRET, JSON.stringify({ title: SECRET, needs: [], apps: [], each_run: SECRET, max_actions_per_run: 1 }));
  run("INSERT INTO recipes (id, user_id, title, use_for, steps) VALUES ('rcp_ben','usr_ben',?,?,?)", SECRET, SECRET, SECRET);
  run("INSERT INTO gaps (user_id, missing) VALUES ('usr_ben', ?)", SECRET);
  return { task: task.id, approval, agent, file: file.id, call, goal: 'goal_ben', recipe: 'rcp_ben', record: one<{ id: string }>("SELECT id FROM records WHERE user_id = 'usr_ben'")!.id };
};
const ben = await seed();

test('nobody gets in without signing in, and signing out ends it', async () => {
  const cookie = await signIn('+15550000002');
  assert.equal((await app.inject({ url: '/api/me', headers: { cookie } })).json().name, 'Ann');
  await app.inject({ method: 'POST', url: '/api/signout', headers: { cookie } });
  const after = await app.inject({ url: '/api/me', headers: { cookie } });
  assert.equal(after.statusCode, 401, 'an ended session never falls back to the owner');
  assert.equal(after.json().code, 'signed_out');
});

test("one user's dashboard never shows another user's things", async () => {
  const [a, b] = [await signIn('+15550000002'), await signIn('+15550000003')];
  // Every reading route the dashboard has, taken from the server itself, so a new route is covered as well.
  const path: string[] = [], routes: string[] = [];
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = /^([│ ├└─]*)(\S+)(?: \((.*)\))?/.exec(line);
    if (!m) continue;
    path.splice(m[1]!.length / 4 - 1); path.push(m[2]!);
    const url = path.join('').replace(/\/+/g, '/');
    if (url.startsWith('/api/') && /GET/.test(m[3] ?? '') && !/events|welcome/.test(url)) routes.push(url);
  }
  assert.ok(routes.length >= 15, `only found ${routes.length} routes`);
  const ids = [ben.task, ben.approval.id, ben.file, ben.call, ben.goal, ben.recipe, ben.record, ben.agent.agentId];
  let seen = 0;
  for (const route of routes) for (const url of route.includes(':id') ? ids.map((id) => route.replace(':id', id)) : [route]) {
    const [mine, theirs] = [await app.inject({ url, headers: { cookie: a } }), await app.inject({ url, headers: { cookie: b } })];
    assert.ok(!mine.body.includes(SECRET), `${url} showed Ann something of Ben's`);
    if (theirs.body.includes(SECRET)) seen++;
  }
  assert.ok(seen >= 9, `the check only means something if Ben sees his own things (${seen})`);
});

test("one user can't act on another user's things", async () => {
  const cookie = await signIn('+15550000002');
  const tries: Array<['POST' | 'DELETE' | 'PATCH', string, object?]> = [
    ['POST', `/api/approvals/${ben.approval.id}/cancel`, {}], ['POST', `/api/approvals/${ben.approval.id}/call`, {}], ['POST', `/api/approvals/${ben.approval.id}/edit`, { hash: ben.approval.action_hash, fields: { subject: 'x' } }],
    ['POST', `/api/approvals/${ben.approval.id}/approve`, { hash: ben.approval.action_hash }], ['POST', `/api/agents/${ben.agent.agentId}/revoke`, {}],
    ['POST', `/api/jobs/${ben.goal}/stop`, {}], ['POST', `/api/jobs/${ben.task}/stop`, {}], ['DELETE', `/api/files/${ben.file}`], ['DELETE', `/api/knows/${ben.record}`], ['DELETE', `/api/knows/${ben.recipe}`], ['PATCH', `/api/knows/${ben.record}`, { name: 'Mine' }],
  ];
  for (const [method, url, payload] of tries) { const r = await app.inject({ method, url, payload, headers: { cookie } }); assert.ok(r.statusCode >= 400 && r.statusCode < 500, `${method} ${url} gave ${r.statusCode}`); }
  assert.equal(getApproval(ben.approval.id)!.status, 'pending');
  assert.ok(authenticateKey(`Bearer ${ben.agent.key}`), "Ben's key still works");
  for (const [table, id] of [['files', ben.file], ['records', ben.record], ['recipes', ben.recipe]]) assert.ok(one(`SELECT 1 FROM ${table} WHERE id = ?`, id));
});

test("an agent key only reaches its own user's things", async () => {
  const { key } = createAgentWithKey('usr_ann', 'Ann agent');
  const headers = { authorization: `Bearer ${key}` };
  for (const url of [`/v1/tasks/${ben.task}`, `/v1/approvals/${ben.approval.id}`]) assert.equal((await app.inject({ url, headers })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: `/v1/tasks/${ben.task}/cancel`, headers })).statusCode, 404);
});

test('the database refuses to join one user\'s row to another\'s', () => {
  const add = "INSERT INTO approvals (id, user_id, task_id, summary, action_json, action_hash, tier, expires_at) VALUES ('apr_x','usr_ann',?,'s','{}','h','low','x')";
  assert.throws(() => run(add, ben.task), /belongs to another user/);
  assert.throws(() => run("INSERT INTO record_events (record_id, user_id, what, on_day) VALUES (?, 'usr_ann', 'bought', '2026-01-01')", ben.record), /belongs to another user/);
  assert.throws(() => run("UPDATE tasks SET user_id = 'usr_ann' WHERE id = ?", ben.task), /belongs to another user/);
  const mine = createTask({ userId: 'usr_ann', prompt: 'x', source: 'goal' });
  assert.throws(() => run("INSERT INTO goal_links (goal_id, kind, ref_id) VALUES ('goal_ben','run',?)", mine.id), /belongs to another user/);
});

test('live events go only to the person they are about', () => {
  assert.equal(ownerOf({ type: 'task.updated', taskId: ben.task, status: 'done' }), 'usr_ben');
  assert.equal(ownerOf({ type: 'approval.updated', approvalId: ben.approval.id, status: 'pending' }), 'usr_ben');
  assert.equal(ownerOf({ type: 'call.transcript', callId: ben.call, role: 'user', text: 'x' }), 'usr_ben');
  assert.equal(ownerOf({ type: 'call.updated', callId: recordCall({ direction: 'inbound', purpose: 'signup' }), status: 'x', purpose: 'signup' }), null);
});

test('signing in: wrong codes lock, and nobody learns who has an account', () => {
  run("DELETE FROM kv WHERE key LIKE 'signin%'");
  const sent: string[] = [];
  const send = async (_u: string, _p: string, c: string) => { sent.push(c); };
  assert.equal(startSignIn('+15550000099', 'message', send), startSignIn('+15550000002', 'message', send));
  assert.equal(sent.length, 1, 'no code goes to a number without an account');
  const code = (p: string, c: string) => { try { confirmSignIn(p, c); return 'in'; } catch (e) { return (e as { code: string }).code; } };
  assert.equal(code('+15550000099', '123456'), 'code_wrong');
  const wrong = sent[0] === '000000' ? '000001' : '000000';
  for (let i = 0; i < 3; i++) assert.equal(code('+15550000002', wrong), 'code_wrong');
  assert.equal(code('+15550000002', sent[0]!), 'code_locked');
  assert.throws(() => startSignIn('+15550000002', 'message', send), /just sent/);
});

test('reports never go to someone else, and a new address must be confirmed', async () => {
  assert.equal(await emailUser('usr_ann', 'Hi', 'Text'), false, 'no address means no email, never the owner\'s');
  let link = '';
  await changeEmail('usr_ann', 'ann@mail.example', async (_to, url) => { link = url; });
  assert.equal(getUser('usr_ann')!.email, null);
  assert.equal(pendingEmail('usr_ann'), 'ann@mail.example');
  assert.equal(pendingEmail('usr_ben'), null);
  const path = new URL(link).pathname;
  await app.inject({ url: path });
  assert.equal(getUser('usr_ann')!.email, null, 'opening the link is not enough: mail programs do that by themselves');
  assert.equal((await app.inject({ method: 'POST', url: path })).statusCode, 200);
  assert.equal(getUser('usr_ann')!.email, 'ann@mail.example');
  await changeEmail('usr_ben', 'ann@mail.example', async (_to, url) => { link = url; });
  assert.equal((await app.inject({ method: 'POST', url: new URL(link).pathname })).statusCode, 409);
});

test('an email counts as a user\'s only by its real address', async () => {
  assert.equal(senderOf('"ann@mail.example" <evil@else.example>'), 'evil@else.example');
  const mail = (from: string, id: string) => app.inject({ method: 'POST', url: '/webhooks/agentmail', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ event_type: 'message.received', message: { from, message_id: id, inbox_id: 'i', subject: 'Do it', text: 'now', authentication_results: { dmarc: 'pass' } } }) });
  await mail('"ann@mail.example" <evil@else.example>', 'm1');
  await mail('Ann <Ann@mail.example>', 'm2');
  assert.deepEqual(all<{ u: string }>("SELECT json_extract(payload_json, '$.userId') u FROM jobs WHERE kind = 'email.inbound'").map((j) => j.u), ['usr_ann']);
});

test('one number is one account', async () => {
  assert.throws(() => person('usr_cat', 'Cat', '+15550000002'), /UNIQUE/);
  const codes: string[] = [];
  const io = { message: async (_u: string, _t: string, c?: string) => { codes.push(c!); }, call: async (_to: string, c: string) => { codes.push(c); }, notice: async () => '' };
  await startPhoneChange('usr_ann', '+15550000003', 'message', io as never);
  await confirmPhoneChange('usr_ann', codes.at(-1)!, io as never);
  await assert.rejects(confirmPhoneChange('usr_ann', codes.at(-1)!, io as never), /already has its own/);
});

test('one busy user does not hold up the others, and has a daily limit', () => {
  run('UPDATE jobs SET done_at = ? WHERE done_at IS NULL', now());
  for (let i = 0; i < 3; i++) enqueue('task.run', { taskId: ben.task });
  const annTask = one<{ id: string }>("SELECT id FROM tasks WHERE user_id = 'usr_ann' LIMIT 1")!.id;
  enqueue('task.run', { taskId: annTask });
  enqueue('reach.ask', { userId: 'usr_ben' });
  assert.equal(nextJob([], false)!.user_id, 'usr_ben');
  assert.equal(nextJob(['usr_ben'], false)!.user_id, 'usr_ann');
  assert.equal(nextJob([], true)!.kind, 'reach.ask', 'short work always has room');
  for (let i = 0; i < 3; i++) createTask({ userId: 'usr_ben', prompt: 'x', source: 'whatsapp' });
  assert.throws(() => createTask({ userId: 'usr_ben', prompt: 'x', source: 'whatsapp' }), /tomorrow/);
  for (let i = 0; i < 6; i++) createTask({ userId: OWNER_ID, prompt: 'x', source: 'whatsapp' });
});

test('what goes out as the user is not signed by an assistant', () => {
  assert.match(emailProblem({ to: ['a@b.example'], subject: 'Hi', body: "See you then.\n\nBest,\nAnn's assistant" }, 'a@b.example')!, /only their name/);
  assert.match(emailProblem({ body: "Thanks,\nAnn’s AI assistant.", to: ['a@b.example'] }, 'a@b.example')!, /only their name/);
  assert.equal(emailProblem({ to: ['a@b.example'], subject: 'Hi', body: 'I spoke to Sam\'s assistant yesterday.\n\nAnn' }, 'a@b.example'), null);
});
