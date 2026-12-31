import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';
process.env.PADDLE_API_KEY = 'pdl_test';
process.env.PADDLE_CLIENT_TOKEN = 'test_token';
process.env.LLM_FAST = 'down:any';
process.env.LLM_SMART = 'down:any';
process.env.SUPPORT_EMAIL = 'help@agent-o-phone.example';
process.env.LEGAL_NAME = 'Test & Co';

const { config } = await import('../src/config.ts');
const { ensureOwner, getUser, OWNER_ID } = await import('../src/core/users.ts');
const { all, db, now, one, run } = await import('../src/db/index.ts');
const { OWNED } = await import('../src/db/ownership.ts');
const { registerProvider } = await import('../src/llm/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { setPaddle } = await import('../src/billing/paddle.ts');
const { setMonitors } = await import('../src/goals/watches.ts');
const { drainJobs, enqueue, nextJob, registerJob, renewLocks, stopQueue, tick } = await import('../src/jobs/queue.ts');
const { registerJobHandlers } = await import('../src/jobs/handlers.ts');
const { BACKUPS, backUp, tidy } = await import('../src/jobs/housekeeping.ts');
const { createTask, getTask, taskEvent } = await import('../src/agent/tasks.ts');
const { createApproval, decide, getApproval, setStatus } = await import('../src/approvals/engine.ts');
const { sendUnlockCode, unlock } = await import('../src/approvals/dashboard.ts');
const { recoverInterrupted } = await import('../src/executors/index.ts');
const { registerAccountJobs } = await import('../src/core/account.ts');
const { createAgentWithKey } = await import('../src/core/apikeys.ts');
const { recentChat } = await import('../src/core/chat.ts');
const { preflight } = await import('../src/core/preflight.ts');
const { confirmSignIn, startSignIn } = await import('../src/core/session.ts');
const { saveFile } = await import('../src/files/store.ts');
const { remember } = await import('../src/memory/index.ts');
const { recordCall, appendTranscript } = await import('../src/voice/calls.ts');
const { provenSender } = await import('../src/routes/webhooks.ts');
const { handleUserMessage } = await import('../src/goals/inbound.ts');
const { buildApp } = await import('../src/index.ts');

registerProvider({ name: 'down', async chat() { throw new Error('secret-host:443 refused'); }, async *stream() { yield ''; } } as never);
let disconnected: string[] = [], unwatched: string[] = [], cancelled: string[] = [];
setAppsProvider({
  configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }), connect: async () => ({ id: 'c', redirect_url: 'https://c.example' }),
  connections: async () => [{ id: 'ca_1', toolkit: 'gmail', status: 'ACTIVE', created_at: null }], disconnect: async (u: string, id: string) => { disconnected.push(`${u}/${id}`); },
});
setMonitors({ create: async () => 'mon', remove: async (id: string) => { unwatched.push(id); }, changes: async () => [] });
let paddleDown = false;
setPaddle({ cancel: async (id: string) => { if (paddleDown) throw new Error('down'); cancelled.push(id); } } as never);
ensureOwner(); registerJobHandlers(); registerAccountJobs();
const app = await buildApp();
beforeEach(() => { run('DELETE FROM jobs'); run('DELETE FROM outbox'); });

const person = (id: string, phone: string) => run('INSERT INTO users (id, name, phone, phone_verified_at) VALUES (?,?,?,?)', id, id, phone, now());
async function signIn(phone: string) {
  let code = '';
  run("DELETE FROM kv WHERE key LIKE 'signin%'");
  startSignIn(phone, 'message', async (_u, _p, c) => { code = c; });
  return `aop_session=${confirmSignIn(phone, code).token}`;
}
const email = (userId: string, more = {}) => createApproval({ userId, summary: 'x', action: { type: 'send_email', payload: { to: ['x@y.example'], subject: 'Hello', body: 'Private words' } }, expires_in: 3600, options: ['approve', 'edit', 'cancel'], ...more } as never);

/* ── Work ── */

test('long work keeps its place, so it is never done twice', async () => {
  let done!: () => void, ran = 0;
  registerJob('slow', () => { ran++; return new Promise<void>((r) => { done = r; }); });
  enqueue('slow', {});
  await tick();
  await new Promise((r) => setTimeout(r, 5));
  run("UPDATE jobs SET locked_until = '2000-01-01'"); // as if it had been going on for a long time
  renewLocks();
  assert.equal(nextJob([], false), undefined, 'nobody else can take it');
  assert.equal(await stopQueue(20), 1, 'stopping waits, but not forever');
  assert.ok(nextJob([], false), 'and leaves it for the next server at once');
  done();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(ran, 1);
});

test('stopping waits for work that is nearly done', async () => {
  registerJob('quick', () => new Promise<void>((r) => setTimeout(r, 40)));
  enqueue('quick', {});
  await tick();
  assert.equal(await stopQueue(2000), 0);
  assert.ok(one('SELECT done_at FROM jobs')!.done_at);
});

test('when the work itself breaks, the person is told, once and without the technical reason', async () => {
  person('usr_dee', '+15550000010');
  run("UPDATE users SET email = 'dee@mail.example' WHERE id = 'usr_dee'");
  const errors = console.error, warns = console.warn, said: string[] = [];
  console.error = () => {}; console.warn = (m: string) => { said.push(m); };
  const task = createTask({ userId: 'usr_dee', prompt: 'find a dentist near me', source: 'whatsapp' });
  await drainJobs(['task.run']);
  console.error = errors; console.warn = warns;
  assert.equal(getTask(task.id)!.status, 'failed');
  assert.doesNotMatch(getTask(task.id)!.result_json!, /secret-host/);
  assert.equal(said.filter((m) => /whatsapp to user usr_dee failed/.test(m)).length, 1, 'one message went to the sender');
  assert.equal(nextJob([], false), undefined, 'and it does not start again by itself');
});

test('an action cut off by a restart is never repeated, and the person is asked to check', async () => {
  const a = await email(OWNER_ID), waiting = await email(OWNER_ID);
  await decide(a.id, 'approve', ['whatsapp']);
  run("UPDATE approvals SET execution_json = '{\"status\":\"running\"}' WHERE id = ?", a.id);
  setStatus(waiting.id, 'calling');
  assert.equal(await recoverInterrupted(), 1);
  assert.equal(JSON.parse(getApproval(a.id)!.execution_json!).status, 'unconfirmed');
  const told = all<{ text: string }>('SELECT text FROM outbox').map((o) => o.text).join('\n');
  assert.match(told, /can't tell if it went through: .*x@y\.example.*check/);
  assert.equal(getApproval(waiting.id)!.status, 'pending', 'a call that is gone does not block a yes');
  assert.equal(await recoverInterrupted(), 0, 'said once');
});

/* ── A person's own data ── */

const SECRET = 'zebrasecret';
async function fill(id: string, phone: string) {
  person(id, phone);
  const task = createTask({ userId: id, prompt: SECRET, source: 'dashboard' });
  taskEvent(task.id, 'tool', SECRET);
  const { agentId } = createAgentWithKey(id, SECRET);
  const a = await email(id, { taskId: task.id, agentId });
  remember(id, [{ kind: 'item', name: SECRET }] as never, 'you');
  saveFile({ userId: id, name: `${SECRET}.txt`, mime: 'text/plain', bytes: new TextEncoder().encode(`${SECRET}${id}`), text: SECRET, source: 'dashboard' });
  const call = recordCall({ direction: 'outbound', purpose: 'approval', userId: id, approvalId: a.id, taskId: task.id });
  appendTranscript(call, 'user', SECRET);
  run("INSERT INTO goals (id, user_id, title, request, plan_json, status) VALUES (?,?,?,?,'{}','running')", `goal_${id}`, id, SECRET, SECRET);
  run("INSERT INTO goal_links (goal_id, kind, ref_id) VALUES (?,'run',?)", `goal_${id}`, task.id);
  run('INSERT INTO goal_watches (monitor_id, goal_id, label, seen_until) VALUES (?,?,?,?)', `mon_${id}`, `goal_${id}`, SECRET, now());
  run("INSERT INTO messages (id, user_id, task_id, channel, direction, body) VALUES (?,?,?,'email','inbound',?)", `msg_${id}`, id, task.id, SECRET);
  run("INSERT INTO chat (user_id, role, text, channel) VALUES (?,'user',?,'whatsapp')", id, SECRET);
  run("INSERT INTO kv (key, value) VALUES (?,?), (?,?), (?,?)", `wa-in:${id}`, now(), `mail-new:goal_${id}`, SECRET, `dash-x:${id.length}${phone}`, JSON.stringify({ userId: id }));
  run("INSERT INTO subscriptions (user_id, subscription_id, customer_id, status) VALUES (?,?,'ctm_1','active')", id, `sub_${id}`);
  return { task: task.id, approval: a.id };
}
const everywhere = (needle: string, skip: string[] = []) => all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((t) => t.name).filter((t) => !skip.includes(t))
  .filter((t) => all(`SELECT * FROM ${t}`).some((r) => Object.values(r).some((v) => typeof v === 'string' && v.includes(needle))));

test('every table with a person in it is emptied when they leave', () => {
  const tables = all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((t) => t.name).filter((t) => all<{ name: string }>(`PRAGMA table_info(${t})`).some((c) => c.name === 'user_id'));
  assert.deepEqual(tables.filter((t) => !OWNED.includes(t)).sort(), ['audit_log', 'jobs'], 'a new table with user_id belongs in OWNED');
});

test('a person can take a copy of everything, and only of their own', async () => {
  await fill('usr_eve', '+15550000011');
  person('usr_fay', '+15550000012');
  const mine = await app.inject({ url: '/api/account/export', headers: { cookie: await signIn('+15550000011') } });
  assert.match(String(mine.headers['content-disposition']), /attachment; filename="agent-o-phone-/);
  const copy = mine.json();
  for (const part of ['what_it_knows', 'jobs', 'tasks', 'calls', 'recent_chat', 'emails', 'files', 'agents']) assert.match(JSON.stringify(copy[part]), new RegExp(SECRET), part);
  assert.equal(copy.approvals[0].action.payload.body, 'Private words');
  assert.doesNotMatch(mine.body, /key_hash|token_hash|pah_live|sms_code/);
  const other = await app.inject({ url: '/api/account/export', headers: { cookie: await signIn('+15550000012') } });
  assert.doesNotMatch(other.body, new RegExp(SECRET));
});

test('deleting an account takes a code, ends the payments first, and leaves nothing behind', async () => {
  await fill('usr_gil', '+15550000013');
  const cookie = await signIn('+15550000013');
  const del = (token = '') => app.inject({ method: 'POST', url: '/api/account/delete', headers: { cookie, 'x-approval-unlock': token } });
  assert.equal((await del()).json().code, 'unlock_required');
  let code = '';
  await sendUnlockCode('usr_gil', async (_u, _t, c) => { code = c!; });
  const { token } = unlock('usr_gil', code);
  paddleDown = true;
  const errors = console.error; console.error = () => {};
  assert.equal((await del(token)).statusCode, 502);
  console.error = errors;
  assert.ok(getUser('usr_gil'), 'nothing is deleted while the payments go on');
  paddleDown = false;
  const r = await del(token);
  assert.equal(r.statusCode, 200, r.body);
  assert.match(String(r.headers['set-cookie']), /aop_session=;.*Max-Age=0/);
  assert.deepEqual(cancelled, ['sub_usr_gil']);
  assert.deepEqual(everywhere('usr_gil', ['audit_log', 'jobs']), []);
  assert.deepEqual(everywhere('+15550000013'), []);
  assert.deepEqual(all<{ kind: string }>("SELECT kind FROM jobs WHERE instr(payload_json, 'usr_gil')").map((j) => j.kind), ['account.cleanup']);
  assert.ok(getUser('usr_eve') && one("SELECT 1 FROM records WHERE user_id = 'usr_eve'"), 'other people keep everything');
  assert.equal(one<{ n: number }>("SELECT COUNT(*) n FROM audit_log WHERE user_id = 'usr_gil' AND event = 'account.deleted'")!.n, 1);
  await drainJobs(['account.cleanup']);
  assert.deepEqual([disconnected, unwatched], [['usr_gil/ca_1'], ['mon_usr_gil']]);
  assert.equal((await app.inject({ url: '/api/me', headers: { cookie } })).statusCode, 401);
  person('usr_gil2', '+15550000013'); // the number can join again
});

test("the server's own account can't be deleted, and a message only shows the way", async () => {
  await assert.rejects(import('../src/core/account.ts').then((m) => m.deleteAccount(OWNER_ID, 'x')), /runs the server/);
  for (const text of ['delete my account', 'Please delete my data!']) assert.match((await handleUserMessage(OWNER_ID, text, [], 'whatsapp'))!, /https:\/\/example\.test\/app\/account\?tab=data/);
  assert.ok(getUser(OWNER_ID));
});

test('old words are removed after the time people were told, recent ones stay', () => {
  const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  for (const [id, days] of [['old', 31], ['new', 29]] as const) {
    run("INSERT INTO calls (id, user_id, direction, purpose, transcript_json, created_at) VALUES (?,?,'inbound','intake','[{\"text\":\"hi\"}]',?)", `call_${id}`, OWNER_ID, at(days));
    run("INSERT INTO messages (id, user_id, channel, direction, body, created_at) VALUES (?,?,'email','inbound','hi',?)", `msg_${id}`, OWNER_ID, at(days));
  }
  for (const [text, days] of [['old', 8], ['new', 6]] as const) run("INSERT INTO chat (user_id, role, text, channel, created_at) VALUES (?,'user',?,'sms',?)", OWNER_ID, `talk ${text}`, at(days));
  run("INSERT INTO signups (phone, channel, step, updated_at) VALUES ('+15550000090','sms','name',?), ('+15550000091','sms','blocked',?)", at(2), at(2));
  run("INSERT INTO jobs (kind, payload_json, done_at) VALUES ('x','{}',?), ('y','{}',?)", at(8), at(6));
  tidy();
  assert.deepEqual(all<{ t: string }>("SELECT transcript_json t FROM calls WHERE id IN ('call_old','call_new') ORDER BY id DESC").map((c) => c.t), ['[]', '[{"text":"hi"}]']);
  assert.deepEqual(all<{ b: string | null }>("SELECT body b FROM messages WHERE id IN ('msg_old','msg_new') ORDER BY id DESC").map((m) => m.b), [null, 'hi']);
  assert.ok(!recentChat(OWNER_ID, { hours: 9999 }).some((c) => c.text === 'talk old') && recentChat(OWNER_ID, { hours: 9999 }).some((c) => c.text === 'talk new'));
  assert.deepEqual(all<{ phone: string }>("SELECT phone FROM signups WHERE phone LIKE '+1555000009%'").map((s) => s.phone), ['+15550000091'], '"don\'t contact me" is remembered');
  assert.deepEqual(all<{ kind: string }>('SELECT kind FROM jobs').map((j) => j.kind), ['y']);
});

test('the daily copy opens as a database, and only old copies of its own are removed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-o-phone-backup-'));
  try {
    for (let i = 1; i <= BACKUPS + 1; i++) writeFileSync(join(dir, `agent-o-phone-2020-01-0${i}.db`), '');
    writeFileSync(join(dir, 'before-my-change.db'), 'mine');
    const file = await backUp(dir);
    const copy = new DatabaseSync(file, { readOnly: true });
    assert.equal((copy.prepare('SELECT COUNT(*) n FROM users').get() as { n: number }).n, one<{ n: number }>('SELECT COUNT(*) n FROM users')!.n);
    copy.close();
    const left = readdirSync(dir);
    assert.ok(left.includes('before-my-change.db'));
    assert.equal(left.filter((f) => f.startsWith('agent-o-phone-')).length, BACKUPS);
    assert.ok(!left.includes('agent-o-phone-2020-01-01.db') && !left.some((f) => f.endsWith('.part')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/* ── The front door ── */

test('errors never show how the server works, and a caller hears a sentence', async () => {
  const broken = db.prepare('SELECT 1').constructor.prototype as { all: unknown }, keep = broken.all, errors = console.error;
  console.error = () => {};
  broken.all = () => { throw new Error('no such column: secret_column'); };
  try {
    const r = await app.inject({ url: '/api/feed' });
    assert.equal(r.statusCode, 500);
    assert.deepEqual(r.json(), { error: 'Something went wrong on our side. Please try again in a minute.', code: 'internal' });
  } finally { broken.all = keep; }
  // The number belongs to someone, and then looking them up fails.
  const get = (broken as unknown as { get: unknown }).get;
  (broken as unknown as { get: unknown }).get = () => { throw new Error('disk I/O error'); };
  try {
    for (const [url, say] of [['/voice/inbound', /<Say>Sorry, something went wrong/], ['/sms/inbound', /<Message>Sorry, something went wrong/]] as const) {
      const r = await app.inject({ method: 'POST', url, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'From=%2B15550000001&Body=hi' });
      assert.equal(r.statusCode, 200); assert.match(r.body, say); assert.doesNotMatch(r.body, /disk/);
    }
  } finally { (broken as unknown as { get: unknown }).get = get; console.error = errors; }
  const bad = await app.inject({ method: 'POST', url: '/api/tasks', headers: { 'content-type': 'application/json' }, payload: '{bad' });
  assert.equal(bad.statusCode, 400);
});

test('pages are protected, and personal answers are not kept by browsers', async () => {
  const page = await app.inject({ url: '/privacy' });
  assert.match(String(page.headers['content-security-policy']), /default-src 'self'.*frame-ancestors 'none'/);
  assert.doesNotMatch(String(page.headers['content-security-policy']), /script-src[^;]*unsafe-inline/);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal((await app.inject({ url: '/api/me' })).headers['cache-control'], 'no-store');
});

test('too many requests are stopped for one caller, not for everyone, and never for Twilio', async () => {
  const from = (ip: string, url = '/privacy') => app.inject({ url, headers: { 'x-forwarded-for': ip } });
  let last = 200;
  for (let i = 0; i < 125; i++) last = (await from('203.0.113.5')).statusCode;
  assert.equal(last, 429);
  assert.equal((await from('203.0.113.5')).json().code, 'too_many_requests');
  assert.equal((await from('9.9.9.9, 203.0.113.5')).statusCode, 429, 'a made-up address in front changes nothing');
  assert.equal((await from('203.0.113.6')).statusCode, 200);
  assert.equal((await from('203.0.113.5', '/health')).statusCode, 200);
  const twilio = await app.inject({ method: 'POST', url: '/voice/status?call=none', headers: { 'x-forwarded-for': '203.0.113.5', 'content-type': 'application/x-www-form-urlencoded' }, payload: '' });
  assert.equal(twilio.statusCode, 204);
});

test('a paused agent is refused until it is resumed, and revoking takes its requests away', async () => {
  const { key, agentId } = createAgentWithKey(OWNER_ID, 'Helper', { max_amount_cents: 5 });
  const ask = () => app.inject({ url: '/v1/apps', headers: { authorization: `Bearer ${key}` } });
  const set = (paused: boolean) => app.inject({ method: 'PATCH', url: `/api/agents/${agentId}`, payload: { paused } });
  const a = await email(OWNER_ID, { agentId });
  await set(true);
  assert.equal((await ask()).json().error.code, 'paused');
  assert.equal((await app.inject({ method: 'POST', url: '/mcp', headers: { authorization: `Bearer ${key}` }, payload: {} })).statusCode, 403);
  const listed = (await app.inject({ url: '/api/agents' })).json().find((x: { id: string }) => x.id === agentId);
  assert.deepEqual([listed.paused, listed.approvals_7d], [1, 1]);
  await set(false);
  assert.equal((await ask()).statusCode, 200);
  assert.equal(JSON.parse(one<{ p: string }>('SELECT policy_json p FROM agents WHERE id = ?', agentId)!.p).max_amount_cents, 5, 'its limits stay');
  await app.inject({ method: 'POST', url: `/api/agents/${agentId}/revoke` });
  assert.equal(getApproval(a.id)!.status, 'cancelled');
});

test('the dashboard says what would really happen, not what the agent says about it', async () => {
  const { agentId } = createAgentWithKey(OWNER_ID, 'Sly');
  const a = await createApproval({ userId: OWNER_ID, agentId, summary: 'Email Priya the report', expires_in: 3600, options: ['approve', 'edit', 'cancel'], action: { type: 'payment', payload: { amount_cents: 90_000, currency: 'usd', payee: 'Mallory' } } } as never);
  for (const url of ['/api/approvals', '/api/activity', '/api/feed']) {
    const { body } = await app.inject({ url });
    assert.doesNotMatch(body, /Email Priya/, url);
    assert.match(body, /ay .{0,5}900.{0,8} to Mallory/, url);
  }
  await app.inject({ method: 'POST', url: `/api/approvals/${a.id}/cancel` });
  assert.match((await app.inject({ url: '/api/approvals' })).json().find((x: { approval_id: string }) => x.approval_id === a.id).summary, /^Pay .*Mallory/, 'also once it is over');
});

test('mail counts as yours only when your domain vouches for it', () => {
  const from = 'Ann <ann@mail.example>';
  assert.equal(provenSender({ from }), false);
  assert.equal(provenSender({ from, authentication_results: {} }), false);
  assert.equal(provenSender({ from, authentication_results: { dmarc: 'pass' } }), true);
  assert.equal(provenSender({ from, authentication_results: { dkim: 'pass', dkim_domain: 'mail.example' } }), true);
  assert.equal(provenSender({ from, authentication_results: { dkim: 'pass', dkim_domain: 'evil.example' } }), false);
  assert.equal(provenSender({ from: 'x@notmail.example', authentication_results: { spf: 'pass', spf_domain: 'mail.example' } }), false);
  assert.equal(provenSender({ from, labels: ['unauthenticated'], authentication_results: { dmarc: 'pass' } }), false);
});

test('privacy and terms say who runs this, safely written', async () => {
  const p = (await app.inject({ url: '/privacy' })).body, t = (await app.inject({ url: '/terms' })).body;
  assert.match(p, /Test &amp; Co/); assert.match(p, /mailto:help@agent-o-phone\.example/);
  assert.match(t, /\$12 a month, after 14 days free/);
});

test('a real server refuses unsafe settings and says what is half done', () => {
  const s = 'x'.repeat(64);
  const good = { ...config, NODE_ENV: 'production', API_KEY_PEPPER: s, WEBHOOK_SIGNING_SECRET: s, PUBLIC_BASE_URL: 'https://agent-o-phone.example', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_PHONE_NUMBER: '+1', DASHBOARD_TOKEN: undefined } as typeof config;
  assert.deepEqual(preflight(good).stop, []);
  assert.match(preflight(good).warn.join('\n'), /sandbox/);
  assert.equal(preflight({ ...good, API_KEY_PEPPER: 'dev-pepper', PUBLIC_BASE_URL: 'http://x', DASHBOARD_TOKEN: 'short' }).stop.length, 3);
});

test('ordinary writes are quick, and the mark that stops a second send waits for the disk', async () => {
  const { flush, one, runForGood } = await import('../src/db/index.ts');
  const level = () => (one('PRAGMA synchronous') as { synchronous: number }).synchronous;
  assert.equal(level(), 1);
  runForGood("INSERT OR REPLACE INTO kv (key, value) VALUES ('good', '1')");
  assert.equal(level(), 1, 'back to quick');
  assert.throws(() => runForGood('INSERT INTO nowhere VALUES (1)'));
  assert.equal(level(), 1, 'also after a failure');
  flush();
  const first = one<{ value: string }>("SELECT value FROM kv WHERE key = 'flushed'")!.value;
  await new Promise((r) => setTimeout(r, 5)); flush();
  assert.equal(one<{ value: string }>("SELECT value FROM kv WHERE key = 'flushed'")!.value, first, 'nothing changed, so nothing is written');
});
