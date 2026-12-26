import { test, before } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';

const { buildApp } = await import('../src/index.ts');
const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { createAgentWithKey } = await import('../src/core/apikeys.ts');
const { decide, applyEdit, getApproval, effectiveAction } = await import('../src/approvals/engine.ts');
const { verifyReceipt } = await import('../src/core/receipts.ts');
const { run, all } = await import('../src/db/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');

// Emails go out from the user's own mailbox, so these tests run with a connected Gmail.
setAppsProvider({
  configured: true,
  getTool: async () => null,
  listTools: async () => [],
  execute: async () => ({ successful: true, data: {}, error: null }),
  connect: async () => ({ id: 'cr_1', redirect_url: 'https://connect.example/link' }),
  connections: async () => [{ id: 'ca_gmail', toolkit: 'gmail', status: 'ACTIVE', created_at: null }],
  disconnect: async () => {},
});

let app: Awaited<ReturnType<typeof buildApp>>;
let key: string;
const email = { type: 'send_email', payload: { to: ['support@acme.com'], subject: 'Cancel my trial', body: 'Please cancel my trial.' } };

before(async () => {
  ensureOwner();
  key = createAgentWithKey(OWNER_ID, 'Test agent', { max_amount_cents: 10_000 }).key;
  app = await buildApp();
});

const post = (url: string, body: unknown, auth = key) => app.inject({ method: 'POST', url, payload: body as object, headers: { authorization: `Bearer ${auth}` } });

test('rejects missing or bad API keys', async () => {
  const r = await post('/v1/approvals', { summary: 'x', action: email }, 'pah_live_nope');
  assert.equal(r.statusCode, 401);
});

test('creates a pending medium-risk approval and asks the user once, through the orchestrator', async () => {
  const r = await post('/v1/approvals', { summary: 'Send cancellation email to Acme', action: email });
  assert.equal(r.statusCode, 202);
  const body = r.json();
  assert.equal(body.status, 'pending');
  assert.equal(body.tier, 'medium');
  assert.match(body.action_hash, /^sha256:/);
  const jobs = all<{ kind: string }>('SELECT kind FROM jobs').map((j) => j.kind);
  assert.equal(jobs.filter((k) => k === 'reach.ask').length, 1);
  assert.ok(!jobs.includes('approval.call'));
  const g = await app.inject({ method: 'GET', url: `/v1/approvals/${body.approval_id}`, headers: { authorization: `Bearer ${key}` } });
  assert.equal(g.json().status, 'pending');
});

test('rejects invalid actions and policy violations', async () => {
  assert.equal((await post('/v1/approvals', { summary: 'x', action: { type: 'send_email', payload: { to: ['not-an-email'] } } })).statusCode, 400);
  const pay = { type: 'payment', payload: { amount_cents: 50_000, currency: 'USD', payee: 'Acme' } };
  assert.equal((await post('/v1/approvals', { summary: 'Pay', action: pay })).statusCode, 403);
});

test('idempotency: same key + same action returns the same approval, different action conflicts', async () => {
  const a = await post('/v1/approvals', { summary: 'x', action: email, idempotency_key: 'k1' });
  const b = await post('/v1/approvals', { summary: 'x', action: email, idempotency_key: 'k1' });
  assert.equal(a.json().approval_id, b.json().approval_id);
  const c = await post('/v1/approvals', { summary: 'x', action: { ...email, payload: { ...email.payload, subject: 'Other' } }, idempotency_key: 'k1' });
  assert.equal(c.statusCode, 409);
});

test('approval issues a receipt bound to the exact hash; edits change the hash', async () => {
  const id = (await post('/v1/approvals', { summary: 'Send', action: email })).json().approval_id as string;
  run("UPDATE approvals SET status = 'calling' WHERE id = ?", id);
  const before = getApproval(id)!.action_hash;
  const edited = await applyEdit(id, { ...effectiveAction(getApproval(id)!), payload: { ...email.payload, body: 'Please cancel. Order 1234.' } } as never);
  assert.notEqual(edited.action_hash, before);
  const done = await decide(id, 'approve', ['voice']);
  assert.equal(done.status, 'edited');
  const claims = await verifyReceipt(done.receipt!, done.action_hash);
  assert.equal(claims.action_hash, done.action_hash);
  await assert.rejects(verifyReceipt(done.receipt!, before));
});

test('high-risk approvals cannot be approved by voice alone', async () => {
  const pay = { type: 'payment', payload: { amount_cents: 4900, currency: 'USD', payee: 'Acme' } };
  const r = await post('/v1/approvals', { summary: 'Pay invoice', action: pay });
  assert.equal(r.json().tier, 'high');
  run("UPDATE approvals SET status = 'calling' WHERE id = ?", r.json().approval_id);
  await assert.rejects(decide(r.json().approval_id, 'approve', ['voice']), /need the code/);
});

test('audit log is append-only', () => {
  assert.throws(() => run("DELETE FROM audit_log"), /append-only/);
});

test('inbound calls from unknown numbers get no access', async () => {
  const r = await app.inject({ method: 'POST', url: '/voice/inbound', payload: 'From=%2B15559999999&CallSid=CA1', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.match(r.body, /can&apos;t open an account for this number right now, but I can show you what I do/);
});

test('known caller gets ConversationRelay TwiML', async () => {
  const r = await app.inject({ method: 'POST', url: '/voice/inbound', payload: 'From=%2B15550000001&CallSid=CA2', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.match(r.body, /<ConversationRelay url="wss:\/\/example.test\/relay"/);
  assert.match(r.body, /dtmfDetection="true"/);
});

test('MCP lists the approval tools', async () => {
  const r = await app.inject({ method: 'POST', url: '/mcp', payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, headers: { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' } });
  assert.equal(r.statusCode, 200, r.body);
  const names = r.json().result.tools.map((t: { name: string }) => t.name);
  assert.deepEqual(names.sort(), ['create_task', 'find_app_tools', 'get_approval', 'get_task', 'list_apps', 'request_approval', 'use_app']);
});
