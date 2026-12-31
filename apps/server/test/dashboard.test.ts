import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';

const { ensureOwner, getUser, OWNER_ID } = await import('../src/core/users.ts');
const { run } = await import('../src/db/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { createApproval, getApproval, setStatus } = await import('../src/approvals/engine.ts');
const { approveInDashboard, editInDashboard, sendUnlockCode, unlock } = await import('../src/approvals/dashboard.ts');
const { handleUserMessage } = await import('../src/goals/inbound.ts');
const { recordCall } = await import('../src/voice/calls.ts');
const { buildApp } = await import('../src/index.ts');

ensureOwner();
setAppsProvider({
  configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }),
  connect: async () => ({ id: 'cr', redirect_url: 'https://connect.example' }),
  connections: async () => [{ id: 'ca_gmail', toolkit: 'gmail', status: 'ACTIVE', created_at: null }], disconnect: async () => {},
});
const app = await buildApp();

let phone: string[] = [];
const toPhone = async (_user: string, text: string) => { phone.push(text); };
const lastCode = () => /\d{6}/.exec(phone.at(-1)!)![0];
/** Codes are limited per minute and per hour; tests start from a clean slate. */
const freshCode = async () => { run("DELETE FROM kv WHERE key LIKE 'dash-code:%'"); await sendUnlockCode(OWNER_ID, toPhone); return lastCode(); };
const email = (to = 'sam@acme.example') => createApproval({ userId: OWNER_ID, summary: 'Email Sam', action: { type: 'send_email', payload: { to: [to], subject: 'Plan', body: 'Hello Sam' } }, expires_in: 3600, options: ['approve', 'edit', 'cancel'] } as never);
const fails = (p: () => unknown, code: string) => assert.rejects(async () => p(), (e: { code?: string }) => e.code === code || assert.fail(`expected ${code}, got ${e.code}: ${(e as Error).message}`));

test('reaching the dashboard API is not enough to approve', async () => {
  const a = await email();
  for (const token of [undefined, '', 'guess', a.id]) await fails(() => approveInDashboard(OWNER_ID, a.id, a.action_hash, token), 'unlock_required');
  const r = await app.inject({ method: 'POST', url: `/api/approvals/${a.id}/approve`, payload: { hash: a.action_hash } });
  assert.equal(r.statusCode, 401);
  assert.equal(r.json().code, 'unlock_required');
  assert.equal(getApproval(a.id)!.status, 'pending');
});

test('the phone code unlocks approving several requests, and works once', async () => {
  const code = await freshCode();
  const r = await app.inject({ method: 'POST', url: '/api/approvals/unlock', payload: { code } });
  const { token } = r.json();
  for (const a of [await email(), await email('lee@acme.example')]) {
    const ok = await app.inject({ method: 'POST', url: `/api/approvals/${a.id}/approve`, payload: { hash: a.action_hash }, headers: { 'x-approval-unlock': token } });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.equal(getApproval(a.id)!.status, 'approved');
    assert.deepEqual(JSON.parse(getApproval(a.id)!.confirmed_via_json), ['dashboard', 'sms']);
  }
  await fails(() => unlock(OWNER_ID, code), 'code_expired');
});

test('wrong codes lock, codes are rate limited, and unlocking runs out', async () => {
  const code = await freshCode();
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 3; i++) await fails(() => unlock(OWNER_ID, wrong), 'code_wrong');
  await fails(() => unlock(OWNER_ID, code), 'code_locked');
  await fails(() => sendUnlockCode(OWNER_ID, toPhone), 'too_soon');

  const { token } = unlock(OWNER_ID, await freshCode());
  run("UPDATE kv SET value = json_set(value, '$.expires', 1) WHERE key LIKE 'dash-unlock:%'");
  const a = await email();
  await fails(() => approveInDashboard(OWNER_ID, a.id, a.action_hash, token), 'unlock_required');
});

test('only the version on screen can be approved, high risk needs a call, and a live call wins', async () => {
  const { token } = unlock(OWNER_ID, await freshCode());
  const a = await email();
  const edited = await editInDashboard(OWNER_ID, a.id, a.action_hash, { subject: 'New plan', to: 'sam@acme.example, lee@acme.example' });
  assert.notEqual(edited.action_hash, a.action_hash);
  assert.deepEqual(JSON.parse(edited.edited_action_json!).payload, { to: ['sam@acme.example', 'lee@acme.example'], subject: 'New plan', body: 'Hello Sam' });
  await fails(() => approveInDashboard(OWNER_ID, a.id, a.action_hash, token), 'changed');
  assert.equal((await approveInDashboard(OWNER_ID, a.id, edited.action_hash, token)).status, 'edited');
  await fails(() => approveInDashboard(OWNER_ID, a.id, edited.action_hash, token), 'not_waiting');

  const pay = await createApproval({ userId: OWNER_ID, summary: 'Pay', action: { type: 'payment', payload: { amount_cents: 500, currency: 'usd', payee: 'Acme' } }, expires_in: 3600, options: ['approve', 'edit', 'cancel'] } as never);
  assert.equal(pay.tier, 'high');
  await fails(() => approveInDashboard(OWNER_ID, pay.id, pay.action_hash, token), 'call_required');

  const live = await email();
  setStatus(live.id, 'calling');
  await fails(() => approveInDashboard(OWNER_ID, live.id, live.action_hash, token), 'on_call');
  await fails(() => editInDashboard(OWNER_ID, live.id, live.action_hash, { subject: 'x' }), 'on_call');
  await fails(() => approveInDashboard('someone-else', live.id, live.action_hash, token), 'unlock_required');
});

test('edits must be valid and can only touch fields the action has', async () => {
  const a = await email();
  for (const fields of [{ to: 'not-an-email' }, { subject: '' }, { bcc: 'spy@evil.example' }, { body: { a: 1 } }, { constructor: 'x' }])
    await fails(() => editInDashboard(OWNER_ID, a.id, a.action_hash, fields as never), 'invalid_edit');
  assert.equal(getApproval(a.id)!.action_hash, a.action_hash);
});

test('the assistant answers to the name the user chose, and unspeakable names are refused', async () => {
  const set = (assistant_name: string) => app.inject({ method: 'PATCH', url: '/api/me', payload: { assistant_name } });
  assert.equal((await set('Xzqt')).statusCode, 400);
  assert.equal((await set('<script>')).statusCode, 400);
  assert.equal(getUser(OWNER_ID)!.assistant_name, 'Agent-O-Phone');
  assert.equal((await set(' aria ')).json().assistant_name, 'Aria');

  const id = recordCall({ direction: 'outbound', purpose: 'test', userId: OWNER_ID });
  const twiml = (await app.inject({ method: 'POST', url: `/voice/outbound?call=${id}`, payload: 'AnsweredBy=human', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).body;
  assert.match(twiml, /it(&apos;|&#39;|')s Aria, your AI assistant from Agent-O-Phone/);
  assert.match(twiml, /hints="[^"]*Aria"/);
  assert.match((await handleUserMessage(OWNER_ID, 'Hey Aria, status', [], 'whatsapp'))!, /no active goals/);
  await app.close();
});
