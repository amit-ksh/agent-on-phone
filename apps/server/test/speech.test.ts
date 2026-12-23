import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';
process.env.LLM_FAST = 'script:any';
process.env.LLM_SMART = 'script:any';

const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { registerProvider } = await import('../src/llm/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { createApproval, getApproval } = await import('../src/approvals/engine.ts');
const { issueRelayPass, recordCall } = await import('../src/voice/calls.ts');
const { handleRelaySocket } = await import('../src/voice/relay.ts');
const { readAloud, spokenSummary } = await import('../src/voice/speech.ts');
const { messageFailed } = await import('../src/notify/index.ts');

ensureOwner();
setAppsProvider({
  configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }),
  connect: async () => ({ id: 'cr', redirect_url: 'https://connect.example' }),
  connections: async () => [{ id: 'ca_gmail', toolkit: 'gmail', status: 'ACTIVE', created_at: null }], disconnect: async () => {},
});

let gist: () => Promise<string>;
registerProvider({
  name: 'script',
  async chat() {
    const text = await gist();
    return { text, toolCalls: [], stop: 'end' as const, provider: 'script', model: 'any', message: { role: 'assistant' as const, content: text } };
  },
  async *stream() { yield ''; },
} as never);

const sentence = (n: number) => `Point ${n} explains why the plan no longer fits our small team and what we need instead.`;
const longBody = Array.from({ length: 20 }, (_, i) => sentence(i + 1)).join(' ');
const email = (body: string) => ({ type: 'send_email' as const, payload: { to: ['sam@acme.example'], subject: 'Our plan', body } });

/** A live approval call for one email, as Twilio would drive it. */
async function callAbout(body: string, summary = 'A harmless thank-you note') {
  const a = await createApproval({ userId: OWNER_ID, summary, action: email(body), expires_in: 3600, options: ['approve', 'edit', 'cancel'] } as never);
  const sent: string[] = [];
  const ws = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send(s: string) { const m = JSON.parse(s); if (m.token) sent.push(m.token); }, close() {} });
  handleRelaySocket(ws as never);
  const tell = async (m: unknown) => { ws.emit('message', JSON.stringify(m)); await new Promise((r) => setTimeout(r, 40)); return sent.at(-1) ?? ''; };
  const id = recordCall({ direction: 'outbound', purpose: 'approval', userId: OWNER_ID, approvalId: a.id });
  await tell({ type: 'setup', customParameters: { pass: issueRelayPass(id) } });
  return { id: a.id, sent, say: (voicePrompt: string) => tell({ type: 'prompt', voicePrompt, last: true }) };
}

test('a short email is read in full, and the agent\'s own summary is never spoken', async () => {
  const c = await callAbout('Please cancel my trial today');
  const heard = await c.say('Yes');
  assert.match(heard, /sam@acme\.example with the subject "Our plan"\. It says: Please cancel my trial today\. Say approve/);
  assert.ok(!c.sent.join(' ').includes('harmless'));
});

test('a long email is summarised by kerr, and "read it" reads all of it', async () => {
  gist = async () => '{"gist": "it says the plan no longer fits and asks for a smaller one."}';
  const c = await callAbout(longBody);
  const heard = await c.say('Yes');
  assert.match(heard, /In short, it says the plan no longer fits and asks for a smaller one\. It's about 3\d0 words\. Say "read it"/);
  assert.ok(!heard.includes('harmless'));

  let all = await c.say('Read it');
  for (let i = 0; i < 10 && /keep reading/.test(c.sent.at(-1)!); i++) all += await c.say('Keep reading');
  for (let n = 1; n <= 20; n++) assert.ok(all.includes(sentence(n)), `sentence ${n} was read`);
  assert.match(all, /That's the whole message/);
  assert.equal(getApproval(c.id)!.status, 'calling', 'reading decides nothing');
  await c.say('Approve');
  for (let i = 0; i < 40 && getApproval(c.id)!.status === 'calling'; i++) await new Promise((r) => setTimeout(r, 25)); // the first receipt creates its signing key
  assert.equal(getApproval(c.id)!.status, 'approved');
});

test('nothing said before the summary is ready can approve', async () => {
  let ready!: (s: string) => void;
  gist = () => new Promise((r) => { ready = r; });
  const c = await callAbout(`${longBody} Slowly.`);
  await c.say('Yes');
  await c.say('Approve');
  assert.equal(getApproval(c.id)!.status, 'calling');
  assert.equal(c.sent.length, 0);
  ready('{"gist": "it asks for a smaller plan"}');
  await new Promise((r) => setTimeout(r, 40));
  assert.match(c.sent.at(-1)!, /it asks for a smaller plan/);
});

test('if no summary can be made, kerr reads how the message starts', async () => {
  gist = async () => { throw new Error('model down'); };
  assert.match(await spokenSummary({ tier: 'medium' }, email(`${longBody} Again.`)), /It starts: Point 1 explains/);
});

test('people in copy and the contents of custom actions are spoken', async () => {
  const cc = { type: 'send_email' as const, payload: { ...email('Hi').payload, cc: ['boss@acme.example'] } };
  assert.match(await spokenSummary({ tier: 'medium' }, cc), /copying boss@acme\.example/);
  assert.match(await spokenSummary({ tier: 'high' }, { type: 'delete_data', payload: { name: 'customers table' } }), /delete data\. The details are\. name: customers table/);
});

test('reading aloud never loses or repeats text', () => {
  for (const text of [longBody, 'x'.repeat(1500), 'word '.repeat(400).trim()]) {
    let from: number | null = 0, out = '';
    while (from !== null) { const r: { part: string; next: number | null } = readAloud(text, from); out += r.part; from = r.next; }
    assert.equal(out.replace(/\s/g, ''), text.replace(/\s/g, ''));
  }
});

test('a message that never arrived is emailed once, and retried if the email fails', async () => {
  const emails: string[] = [];
  const use = { body: async () => 'kerr code: 123456', email: async (_u: string, _s: string, text: string) => { emails.push(text); return true; } };
  assert.equal(await messageFailed(OWNER_ID, 'SM1', { ...use, email: async () => false }), false);
  assert.equal(await messageFailed(OWNER_ID, 'SM1', use), true);
  assert.equal(await messageFailed(OWNER_ID, 'SM1', use), false);
  assert.equal(await messageFailed('someone-else', 'SM2', use), false);
  assert.deepEqual(emails, ['kerr code: 123456']);
});
