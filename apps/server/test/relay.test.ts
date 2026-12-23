import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';

const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { one, run } = await import('../src/db/index.ts');
const { getCall, issueRelayPass, recordCall } = await import('../src/voice/calls.ts');
const { handleRelaySocket } = await import('../src/voice/relay.ts');
const { buildApp } = await import('../src/index.ts');

ensureOwner();

/** A stand-in for Twilio's side of the relay socket. */
function connect() {
  const ws = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, sent: [] as any[], closed: 0, send(s: string) { this.sent.push(JSON.parse(s)); }, close(code: number) { this.closed = code; this.readyState = 3; } });
  handleRelaySocket(ws as never);
  const tell = async (m: unknown) => { ws.emit('message', JSON.stringify(m)); await new Promise((r) => setTimeout(r, 20)); };
  return { ws, tell };
}
const setup = (customParameters: Record<string, string>) => ({ type: 'setup', customParameters });
const testCall = () => recordCall({ direction: 'outbound', purpose: 'test', userId: OWNER_ID });
const status = (id: string) => getCall(id)!.status;

test('knowing a call id is not enough to join the call', async () => {
  const id = testCall();
  const before = status(id);
  const { ws, tell } = connect();
  await tell(setup({ callId: id, pass: id }));
  await tell({ type: 'dtmf', digit: '1' });
  assert.equal(ws.closed, 1008);
  assert.equal(ws.sent.length, 0);
  assert.equal(status(id), before);
});

test('a pass opens its own call once', async () => {
  const id = testCall();
  const pass = issueRelayPass(id);
  const first = connect();
  await first.tell(setup({ pass }));
  assert.equal(status(id), 'in-progress');
  await first.tell({ type: 'dtmf', digit: '1' });
  assert.ok(first.ws.sent.length > 0, 'the call answers');

  const second = connect();
  await second.tell(setup({ pass }));
  assert.equal(second.ws.closed, 1008);
});

test('an expired pass is refused', async () => {
  const id = testCall();
  const pass = issueRelayPass(id);
  run("UPDATE kv SET value = json_set(value, '$.expires', 1) WHERE key = ?", `relay:${pass}`);
  const { ws, tell } = connect();
  await tell(setup({ pass }));
  assert.equal(ws.closed, 1008);
});

test('Twilio is given a working pass, not the call id', async () => {
  const app = await buildApp();
  const id = testCall();
  const r = await app.inject({ method: 'POST', url: `/voice/outbound?call=${id}`, payload: 'AnsweredBy=human', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.ok(!r.body.includes(id));
  const pass = /name="pass" value="([^"]+)"/.exec(r.body)![1]!;
  assert.ok(one('SELECT 1 FROM kv WHERE key = ?', `relay:${pass}`));
  const { tell } = connect();
  await tell(setup({ pass }));
  assert.equal(status(id), 'in-progress');
  await app.close();
});
