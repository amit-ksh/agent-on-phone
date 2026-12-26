import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Webhook } from 'svix';

/** What a real server receives: requests with a signature, checked with a secret. Other tests run without one. */
const secret = `whsec_${Buffer.from('a-secret-only-for-tests-123').toString('base64')}`;
process.env.NODE_ENV = 'test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';
process.env.OWNER_EMAIL = 'sam@mail.example';
process.env.AGENTMAIL_WEBHOOK_SECRET = secret;
process.env.TWILIO_AUTH_TOKEN = 'a-token-only-for-tests';
process.env.PUBLIC_BASE_URL = 'https://example.test';

const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { all } = await import('../src/db/index.ts');
const { buildApp } = await import('../src/index.ts');
ensureOwner();
const app = await buildApp();

test('a signed email from the user becomes a job, and a changed one is refused', async () => {
  const body = JSON.stringify({ event_type: 'message.received', message: { message_id: 'm1', thread_id: 't1', inbox_id: 'i', from: 'Sam <sam@mail.example>', subject: 'Milk', text: 'Add milk', authentication_results: { dmarc: 'pass' } } });
  const at = new Date();
  const send = (payload: string) => app.inject({ method: 'POST', url: '/webhooks/agentmail', payload, headers: { 'content-type': 'application/json', 'svix-id': 'e1', 'svix-timestamp': String(Math.floor(at.getTime() / 1000)), 'svix-signature': new Webhook(secret).sign('e1', at, body) } });
  assert.equal((await send(body.replace('Add milk', 'Add gold'))).statusCode, 400);
  assert.equal((await send(body)).statusCode, 204);
  assert.deepEqual(all<{ u: string }>("SELECT json_extract(payload_json, '$.userId') u FROM jobs WHERE kind = 'email.inbound'").map((j) => j.u), [OWNER_ID]);
});

test("Twilio's requests need its signature", async () => {
  const { default: twilio } = await import('twilio');
  const params = { From: 'whatsapp:+15550000001', Body: 'STATUS' };
  const send = (signature: string) => app.inject({ method: 'POST', url: '/sms/inbound', payload: new URLSearchParams(params).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': signature } });
  assert.equal((await send('wrong')).statusCode, 403);
  assert.equal((await send(twilio.getExpectedTwilioSignature('a-token-only-for-tests', 'https://example.test/sms/inbound', params))).statusCode, 200);
  await app.close();
});
