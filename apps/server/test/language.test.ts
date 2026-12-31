import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.LLM_FAST = 'script:any';
process.env.LLM_SMART = 'script:any';

const { ensureOwner, getUser, OWNER_ID } = await import('../src/core/users.ts');
const { all, one, run } = await import('../src/db/index.ts');
const { registerProvider } = await import('../src/llm/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { ASK_ONE, EXACT, callCode, langOf, localize, noteLanguage } = await import('../src/core/language.ts');
const { parseReply, soundsLikeAnswer } = await import('../src/orchestrator/replies.ts');
const { answerByMessage } = await import('../src/orchestrator/index.ts');
const { createApproval, getApproval } = await import('../src/approvals/engine.ts');
const { conversationRelayTwiml } = await import('../src/voice/twilio.ts');
const { getCall, recordCall } = await import('../src/voice/calls.ts');
const { createTask, getTask } = await import('../src/agent/tasks.ts');
const { runTask } = await import('../src/agent/worker.ts');
const { buildApp } = await import('../src/index.ts');

ensureOwner();
setAppsProvider({
  configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }),
  connect: async () => ({ id: 'cr', redirect_url: 'https://connect.example' }),
  connections: async () => [{ id: 'ca', toolkit: 'gmail', status: 'ACTIVE', created_at: null }], disconnect: async () => {},
});
let translate: (text: string) => string = (t) => t;
let calls = 0, tool: { name: string; args: object } | undefined;
registerProvider({
  name: 'script', async *stream() { yield ''; },
  async chat(_m: string, messages: Array<{ content: string }>) {
    calls++;
    const text = JSON.stringify({ text: translate(messages.at(-1)!.content) });
    return { text, toolCalls: tool ? [{ id: 't1', ...tool }] : [], stop: 'end' as const, provider: 'script', model: 'any', message: { role: 'assistant' as const, content: text } };
  },
} as never);
beforeEach(() => { translate = (t) => t; tool = undefined; for (const t of ['asks', 'jobs']) run(`DELETE FROM ${t}`); run("UPDATE users SET language = 'en-US', language_auto = 1"); });

test('a translation can change the words but never the facts', async () => {
  const text = 'Send an email to priya@acme.example with My CV 2026.pdf attached for $250 on 3 May: "See you Friday". https://x.example/a?b=1 Reply YES or NO, or SHOW 1.';
  let shape = '';
  translate = (t) => { shape = t; return `नमस्ते ${[...t.matchAll(/⟦\d+⟧/g)].map((m) => m[0]).reverse().join(' ')}`; };
  const out = await localize(text, 'hi');
  for (const fact of ['priya@acme.example', 'My CV 2026.pdf', '250', '3', '"See you Friday"', 'https://x.example/a?b=1', 'YES', 'NO', 'SHOW 1']) { assert.ok(out.includes(fact), fact); assert.ok(!shape.includes(fact) || fact === '3', `${fact} was shown to the model`); }
});

test('if a fact goes missing or is doubled, the user gets the English text', async () => {
  for (const bad of [() => 'भेज दिया', (t: string) => `${t} ⟦0⟧`, () => '']) {
    translate = bad;
    const text = `Sent to a${calls}@acme.example`;
    assert.equal(await localize(text, 'hi'), text);
  }
  translate = () => 'तीस ⟦30⟧ सेकंड?'; // a marker the model made up
  assert.equal(await localize('Is now okay for thirty seconds?', 'hi'), 'तीस सेकंड?');
});

test('the question a YES answers is never left to a translation', async () => {
  let shape = '';
  translate = (t) => { shape = t; return t; };
  assert.match(await localize(`${ASK_ONE}\nSend it.\n\nReply YES or NO.`, 'hi'), /^क्या मैं यह करूँ\?/);
  assert.ok(!shape.includes('Should I'), shape);
  assert.match(await localize('Hi, this is your AI assistant from Agent-O-Phone.', 'hi', { spoken: true }), /Agent-O-Phone/);
  assert.ok(!shape.includes('Agent-O-Phone')); // so it can't be dropped
});

test('English costs nothing, and text to approve word for word is never translated', async () => {
  const before = calls;
  assert.equal(await localize('Hello there', 'en-US'), 'Hello there');
  assert.equal(await localize(`${EXACT}Subject: Hi\n\nHello there`, 'hi'), 'Subject: Hi\n\nHello there');
  assert.equal(calls, before);
});

test('yes and no work in the user\'s own words, but only as the whole message', () => {
  assert.deepEqual(parseReply('हाँ', 1), { kind: 'decide', yes: [1], no: [] });
  assert.deepEqual(parseReply('Haan 1, nahi 2', 2), { kind: 'decide', yes: [1], no: [2] });
  assert.deepEqual(parseReply('ஆம்', 1), { kind: 'decide', yes: [1], no: [] });
  assert.deepEqual(parseReply('sí', 1), { kind: 'decide', yes: [1], no: [] });
  assert.deepEqual(parseReply('नहीं।', 1), { kind: 'decide', yes: [], no: [1] });
  assert.equal(parseReply('हाँ लेकिन कल भेजना', 1), null);
  assert.equal(soundsLikeAnswer('हाँ भेज दो'), true);
});

test('a voice message can say no, but can never approve', async () => {
  const ask = async () => {
    const a = await createApproval({ userId: OWNER_ID, summary: 'x', action: { type: 'send_email', payload: { to: ['a@acme.example'], subject: 'Hi', body: 'Hello' } }, expires_in: 3600, options: ['approve', 'cancel'] } as never);
    run("UPDATE asks SET status = 'closed'");
    run('INSERT INTO asks (user_id, items_json) VALUES (?,?)', OWNER_ID, JSON.stringify([{ id: a.id, hash: a.action_hash }]));
    return a;
  };
  const a = await ask();
  assert.match((await answerByMessage(OWNER_ID, 'yes', 'voice_note'))!, /please type YES/);
  assert.match((await answerByMessage(OWNER_ID, 'हाँ', 'voice_note'))!, /please type YES/);
  assert.equal(getApproval(a.id)!.status, 'pending');
  assert.match((await answerByMessage(OWNER_ID, 'no', 'voice_note'))!, /cancelled/);
  assert.equal(getApproval(a.id)!.status, 'cancelled');
});

test('Agent-O-Phone follows the language the user writes in, unless they chose one', () => {
  const me = () => getUser(OWNER_ID)!;
  noteLanguage(me(), 'hi'); assert.equal(me().language, 'hi');
  noteLanguage(me(), 'xx'); assert.equal(me().language, 'hi');
  noteLanguage(me(), 'en'); assert.equal(me().language, 'en');
  run("UPDATE users SET language = 'ta', language_auto = 0");
  noteLanguage(me(), 'en'); assert.equal(me().language, 'ta');
  assert.equal(langOf('hi-IN'), 'hi'); assert.equal(langOf('zz'), 'en');
});

test('calls use the right language, and English where a language is not available', () => {
  const twiml = (language: string, phone = '+15550000001') => conversationRelayTwiml({ greeting: 'Hi', assistant: 'Agent-O-Phone', params: {}, code: callCode({ language, phone }) });
  assert.match(twiml('hi-Latn'), /language="hi-IN" ttsProvider="ElevenLabs" voice="IvLWq57RKibBrqZGpQrC-v4"/);
  assert.match(twiml('te'), /language="te-IN" dtmf/); // Twilio's own native voice
  assert.doesNotMatch(twiml('en-US'), /language=/);
  assert.doesNotMatch(twiml('gu'), /language=/);
  assert.match(twiml('en', '+919999999999'), /language="en-IN"/); // English with the accent of their country
});

test('if a voice cannot start, the call goes on in English, once', async () => {
  run("UPDATE users SET language = 'hi'");
  const app = await buildApp();
  const id = recordCall({ direction: 'outbound', purpose: 'test', userId: OWNER_ID, callSid: 'CA1' });
  const failed = async () => (await app.inject({ method: 'POST', url: '/voice/connect-action', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'CallSid=CA1&SessionStatus=failed&ErrorCode=64101' })).body;
  await app.inject({ method: 'POST', url: `/voice/status?call=${id}`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'CallSid=CA1&CallStatus=in-progress' }); // Twilio says this as soon as it is picked up
  const first = await failed();
  assert.match(first, /<ConversationRelay/); assert.doesNotMatch(first, /language=/);
  assert.equal(getCall(id)!.status, 'in-progress');
  assert.match(await failed(), /<Hangup/);
  assert.equal(getCall(id)!.status, 'completed', 'Agent-O-Phone knows the call is over without waiting for another report');
  await app.close();
});

test('a voice message is handled in the background', async () => {
  const app = await buildApp();
  const r = await app.inject({ method: 'POST', url: '/sms/inbound', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ From: 'whatsapp:+15550000001', Body: '', NumMedia: '1', MediaUrl0: 'https://api.twilio.test/m1', MediaContentType0: 'audio/ogg' }).toString() });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(JSON.parse(one<{ payload_json: string }>("SELECT payload_json FROM jobs WHERE kind = 'voice.note'")!.payload_json), { userId: OWNER_ID, url: 'https://api.twilio.test/m1', type: 'audio/ogg', caption: '' });
  await app.close();
});

test('a task for an app that is not connected sends a sign-in link right away', async () => {
  tool = { name: 'connect_app', args: { app: 'googlecalendar' } };
  const t = createTask({ userId: OWNER_ID, prompt: 'Delete the test event from my calendar', source: 'mcp' });
  await runTask(t.id);
  assert.equal(getTask(t.id)!.status, 'waiting_connection');
  assert.deepEqual(all<{ toolkit: string; task_id: string }>('SELECT toolkit, task_id FROM connect_links').map((l) => ({ ...l })), [{ toolkit: 'googlecalendar', task_id: t.id }]); // they use Gmail, so Google's
});
