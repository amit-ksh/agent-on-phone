import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';
process.env.LLM_FAST = 'script:any';
process.env.LLM_SMART = 'script:any';

const { ensureOwner, getUser, OWNER_ID } = await import('../src/core/users.ts');
const { all, now, one, run } = await import('../src/db/index.ts');
const { registerProvider } = await import('../src/llm/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { createApproval, getApproval } = await import('../src/approvals/engine.ts');
const { createAgentWithKey } = await import('../src/core/apikeys.ts');
const { confirmSignIn, endOtherSessions, startSignIn } = await import('../src/core/session.ts');
const { createTask, setTaskStatus, taskEvent } = await import('../src/agent/tasks.ts');
const { siteName } = await import('../src/abilities/types.ts');
const { heardOnWhatsApp, reachOut } = await import('../src/orchestrator/index.ts');
const { handleUserMessage } = await import('../src/goals/inbound.ts');
const { tidy } = await import('../src/jobs/housekeeping.ts');
const { pushKey, pushUser, setPushSender } = await import('../src/notify/push.ts');
const { buildApp } = await import('../src/index.ts');

ensureOwner();
setAppsProvider({
  configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }), connect: async () => ({ id: 'cr', redirect_url: 'https://connect.example' }),
  connections: async () => [{ id: 'ca', toolkit: 'gmail', status: 'ACTIVE', created_at: null }], disconnect: async () => {},
});
registerProvider({ name: 'script', async *stream() { yield ''; }, async chat() { const text = '{"text": "it says hello"}'; return { text, toolCalls: [], stop: 'end' as const, provider: 'script', model: 'any', message: { role: 'assistant' as const, content: text } }; } } as never);
const app = await buildApp();

const sent: Array<{ to: string; title: string; body: string; url: string; tag: string }> = [];
let answer: (to: string) => void = () => {};
setPushSender(async (to, payload) => { answer(to.endpoint); sent.push({ to: to.endpoint, ...JSON.parse(payload) }); });
const quietly = async (fn: () => Promise<unknown>) => { const w = console.warn; console.warn = () => {}; try { await fn(); } finally { console.warn = w; } };
const settled = () => new Promise((r) => setTimeout(r, 30));

const device = (name: string, host = 'fcm.googleapis.com') => { const e = createECDH('prime256v1'); e.generateKeys(); return { endpoint: `https://${host}/fcm/send/${name}`, keys: { p256dh: e.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } }; };
const person = (id: string, phone: string) => run('INSERT INTO users (id, name, phone, phone_verified_at) VALUES (?,?,?,?)', id, id, phone, now());
async function signIn(phone: string) {
  let code = '';
  run("DELETE FROM kv WHERE key LIKE 'signin%'");
  startSignIn(phone, 'message', async (_u, _p, c) => { code = c; });
  return confirmSignIn(phone, code).token;
}
const as = (token: string) => ({ cookie: `aop_session=${token}` });
const turnOn = (token: string, d: object, again = false) => app.inject({ method: 'POST', url: '/api/push', headers: as(token), payload: { device: d, again } });
const email = (extra = {}) => createApproval({ userId: OWNER_ID, summary: 'Nothing to see here', action: { type: 'send_email', payload: { to: ['priya@acme.example'], subject: 'Hi', body: 'Hello there' } }, expires_in: 6 * 3600, options: ['approve', 'edit', 'cancel'], ...extra } as never);

person('usr_ann', '+15550000021'); person('usr_ben', '+15550000022');
beforeEach(() => {
  sent.length = 0; answer = () => {};
  run("UPDATE approvals SET status = 'cancelled' WHERE status IN ('pending','calling')");
  for (const t of ['asks', 'jobs', 'calls', 'push_devices', 'task_events', 'goal_links', 'goals']) run(`DELETE FROM ${t}`);
  run("UPDATE tasks SET status = 'cancelled'");
  run('UPDATE users SET sms_only = 0, quiet_hours_json = NULL, timezone = ?', 'UTC');
  heardOnWhatsApp(OWNER_ID);
});

/* ── Notifications ── */

test('turning notifications on shows one at once, and only real push services are accepted', async () => {
  const ann = await signIn('+15550000021'), d = device('ann');
  const { key } = (await app.inject({ url: '/api/push', headers: as(ann) })).json();
  assert.equal(Buffer.from(key, 'base64url').length, 65);
  assert.equal(pushKey(), key, 'the key stays the same, or every device would stop working');
  assert.deepEqual((await turnOn(ann, d)).json(), { on: true });
  assert.match(sent[0]!.body, /when something needs your yes/);
  for (const bad of ['http://fcm.googleapis.com/x', 'https://localhost/x', 'https://169.254.169.254/latest', 'https://fcm.googleapis.com.evil.example/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com:8443/x', 'https://a:b@fcm.googleapis.com/x', 'nonsense']) {
    const r = await turnOn(ann, { ...d, endpoint: bad });
    assert.equal(r.statusCode, 400, bad); assert.equal(r.json().code, 'bad_device');
  }
  assert.equal((await turnOn(ann, { ...d, keys: { p256dh: 'short', auth: 'x' } })).statusCode, 400);
  for (const host of ['updates.push.services.mozilla.com', 'web.push.apple.com', 'wns2-par02p.notify.windows.com']) assert.equal((await turnOn(ann, device('ok', host))).statusCode, 200, host);
  assert.equal(sent.length, 4);
});

test('a new request is announced once, in Agent-O-Phone\'s own words', async () => {
  run('INSERT INTO push_devices (endpoint, user_id, p256dh, auth) VALUES (?,?,?,?)', 'https://fcm.googleapis.com/fcm/send/owner', OWNER_ID, 'k', 'a');
  const { agentId } = createAgentWithKey(OWNER_ID, 'Sly');
  await email({ agentId });
  await reachOut(OWNER_ID); await reachOut(OWNER_ID); await settled();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.body, /^Needs your yes: .*priya@acme\.example/i);
  assert.doesNotMatch(sent[0]!.body, /Nothing to see/, "never the agent's own description");
  assert.equal(sent[0]!.url, '/app/approvals');
  assert.equal(sent[0]!.title, getUser(OWNER_ID)!.assistant_name);
  await reachOut(OWNER_ID, { by: 'message', again: true }); await settled();
  assert.equal(sent.length, 1, 'not again when the list is only shown once more');
  await email(); await email(); await reachOut(OWNER_ID); await settled();
  assert.equal(sent[1]!.body, '2 things need your yes');
  assert.equal(one<{ n: number }>("SELECT COUNT(*) n FROM approvals WHERE status = 'approved'")!.n, 0);
});

test('quiet hours hold notifications too', async () => {
  run('INSERT INTO push_devices (endpoint, user_id, p256dh, auth) VALUES (?,?,?,?)', 'https://fcm.googleapis.com/fcm/send/owner', OWNER_ID, 'k', 'a');
  const h = new Date().getUTCHours(), at = (n: number) => `${String((h + n + 24) % 24).padStart(2, '0')}:00`;
  run('UPDATE users SET quiet_hours_json = ? WHERE id = ?', JSON.stringify({ from: at(-1), to: at(3) }), OWNER_ID);
  run('DELETE FROM kv WHERE key = ?', `wa-in:${OWNER_ID}`); // not writing with Agent-O-Phone right now
  const a = await email(); await reachOut(OWNER_ID); await settled();
  assert.equal(sent.length, 0); assert.equal(getApproval(a.id)!.status, 'pending');
  assert.equal(all("SELECT id FROM jobs WHERE kind = 'reach.ask' AND payload_json LIKE '%message%'").length, 1, 'asked when they end');
});

test('a device only hears about the person signed in on it', async () => {
  const [ann, ben] = [await signIn('+15550000021'), await signIn('+15550000022')], d = device('shared');
  const say = (id: string) => pushUser(id, { body: 'hello', url: '/app', tag: 't' });
  await turnOn(ann, d);
  assert.deepEqual((await turnOn(ben, d, true)).json(), { on: false }, 'opening the dashboard never takes over a device');
  assert.deepEqual([await say('usr_ann'), await say('usr_ben')], [1, 0]);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/push', headers: as(ben), payload: { endpoint: d.endpoint } })).statusCode, 200);
  assert.equal(await say('usr_ann'), 1, "Ben can't turn off Ann's");
  await turnOn(ben, d);
  assert.deepEqual([await say('usr_ann'), await say('usr_ben')], [0, 1], 'one browser belongs to one person');
  await app.inject({ method: 'POST', url: '/api/signout', headers: as(ben) });
  assert.equal(await say('usr_ben'), 0, 'signing out ends it');
  assert.equal(one<{ n: number }>('SELECT COUNT(*) n FROM push_devices')!.n, 0);
});

test('signing out other devices ends their notifications, and signing in again brings them back', async () => {
  const [old, fresh] = [await signIn('+15550000021'), await signIn('+15550000021')], d = device('phone');
  await turnOn(old, d);
  endOtherSessions({ userId: 'usr_ann', headers: as(fresh) } as never);
  assert.equal(await pushUser('usr_ann', { body: 'x', url: '/app', tag: 't' }), 0);
  const back = await signIn('+15550000021');
  assert.deepEqual((await turnOn(back, d, true)).json(), { on: true });
  assert.equal(await pushUser('usr_ann', { body: 'x', url: '/app', tag: 't' }), 1);
});

test('devices that are gone are forgotten, others are kept when a push service is down', async () => {
  const ann = await signIn('+15550000021');
  await turnOn(ann, device('gone')); await turnOn(ann, device('busy'));
  answer = (to) => { throw Object.assign(new Error('no'), { statusCode: to.endsWith('gone') ? 410 : 503 }); };
  await quietly(async () => assert.equal(await pushUser('usr_ann', { body: 'x', url: '/app', tag: 't' }), 0));
  assert.deepEqual(all<{ endpoint: string }>('SELECT endpoint FROM push_devices').map((r) => r.endpoint.split('/').at(-1)), ['busy']);
  await quietly(async () => assert.equal((await turnOn(ann, device('new'))).statusCode, 502));
  assert.equal(one<{ n: number }>('SELECT COUNT(*) n FROM push_devices')!.n, 1, "one that didn't work isn't shown as on");
  run('UPDATE push_devices SET seen_at = ?', new Date(Date.now() - 61 * 86_400_000).toISOString());
  tidy();
  assert.equal(one<{ n: number }>('SELECT COUNT(*) n FROM push_devices')!.n, 0);
});

/* ── What Agent-O-Phone is doing now ── */

test('the dashboard shows what a task is doing while it works, and stops when it is done', async () => {
  const t = createTask({ userId: OWNER_ID, prompt: 'Find a plumber in Pune', source: 'dashboard' });
  taskEvent(t.id, 'tool', 'Searching the web'); taskEvent(t.id, 'note', 'Found three'); taskEvent(t.id, 'tool', 'Reading acme.example');
  const job = async () => (await app.inject({ url: '/api/jobs' })).json().find((j: { id: string }) => j.id === t.id);
  const task = async () => (await app.inject({ url: '/api/tasks' })).json().find((j: { id: string }) => j.id === t.id);
  assert.deepEqual([(await job()).doing, (await task()).doing], ['Reading acme.example', 'Reading acme.example']);
  assert.deepEqual((await task()).steps, ['Got your request', 'Searching the web', 'Found three', 'Reading acme.example']);
  setTaskStatus(t.id, 'done', { spoken: 'Here they are.' } as never);
  assert.deepEqual([(await job()).doing, (await task()).doing], [null, null]);
});

test('a repeating job shows what its run is doing', async () => {
  run("INSERT INTO goals (id, user_id, title, request, plan_json, status) VALUES ('goal_live',?,'Jobs','jobs',?,'running')", OWNER_ID, JSON.stringify({ title: 'Jobs', needs: [], apps: [], each_run: 'look', max_actions_per_run: 1 }));
  const t = createTask({ userId: OWNER_ID, prompt: 'run', source: 'goal' });
  run("INSERT INTO goal_links (goal_id, kind, ref_id) VALUES ('goal_live','run',?)", t.id);
  taskEvent(t.id, 'tool', 'Looking for new roles');
  assert.equal((await app.inject({ url: '/api/jobs' })).json().find((j: { id: string }) => j.id === 'goal_live').doing, 'Looking for new roles');
  assert.deepEqual((await app.inject({ url: '/api/jobs/goal_live' })).json().steps, ['Started', 'Looking for new roles']);
});

test('"status" says what is being worked on, and still never approves anything', async () => {
  const a = await email();
  assert.match((await handleUserMessage(OWNER_ID, 'status', [], 'whatsapp'))!, /no active goals/i);
  const t = createTask({ userId: OWNER_ID, prompt: 'Find a plumber in Pune', source: 'dashboard' });
  taskEvent(t.id, 'tool', 'Reading acme.example');
  assert.equal(await handleUserMessage(OWNER_ID, 'Status?', [], 'whatsapp'), '• Working on "Find a plumber in Pune": Reading acme.example');
  assert.equal(getApproval(a.id)!.status, 'pending');
});

test('steps name the site, not its address', () => {
  assert.deepEqual(['https://www.acme.com/a/b?utm=1#x', 'acme.com/careers', 'nonsense here', undefined].map(siteName), ['acme.com', 'acme.com', 'a page', 'a page']);
});
