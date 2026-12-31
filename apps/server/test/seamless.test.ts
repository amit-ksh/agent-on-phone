import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';
process.env.TWILIO_PHONE_NUMBER = '+15550009999';
process.env.OWNER_EMAIL = 'owner@mail.invalid';
process.env.AGENTMAIL_API_KEY = 'pretend';
process.env.AGENTMAIL_OUTBOUND_INBOX_ID = 'agent-o-phone@mail.invalid';
process.env.LLM_FAST = 'script:any';
process.env.LLM_SMART = 'script:any';

const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { all, one, run } = await import('../src/db/index.ts');
const { registerProvider } = await import('../src/llm/index.ts');
const { Saying } = await import('../src/llm/saying.ts');
const { createApproval, getApproval } = await import('../src/approvals/engine.ts');
const { askAboutTask, createTask, getTask } = await import('../src/agent/tasks.ts');
const { asLines, justChatting, note, recentChat } = await import('../src/core/chat.ts');
const { getCall, issueRelayPass, recordCall, triedToReach } = await import('../src/voice/calls.ts');
const { handleRelaySocket } = await import('../src/voice/relay.ts');
const { asksForDemo, wantsToSee, demoLeft, countDemo } = await import('../src/voice/demo.ts');
const { askOnCall, mentionOnCall } = await import('../src/voice/live.ts');
const { greeting } = await import('../src/voice/speech.ts');
const { heardOnWhatsApp } = await import('../src/notify/whatsapp.ts');
const { answeringOn, askedFrom, whereAsked } = await import('../src/notify/index.ts');
const { answerMessage, handleUserMessage, wantsACall } = await import('../src/goals/inbound.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { deliverResult } = await import('../src/jobs/handlers.ts');
const { buildApp } = await import('../src/index.ts');

ensureOwner();
setAppsProvider({ configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }), connect: async () => ({ id: 'cr', redirect_url: 'https://connect.example' }), connections: async () => [{ id: 'ca', toolkit: 'gmail', status: 'ACTIVE', created_at: null }], disconnect: async () => {} } as never);
/** No phone network in tests, so messages take the way round by email, which ends here. */
const mails: { to: string[]; text: string; answers?: string }[] = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!url.hostname.endsWith('agentmail.to')) throw new Error(`no internet in tests: ${url.hostname}`);
  mails.push({ ...JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : '{}'))), answers: /messages\/([^/]+)\/reply$/.exec(url.pathname)?.[1] });
  return Response.json({ message_id: 'm', thread_id: 't' });
}) as typeof fetch;
const app = await buildApp();
type Sent = { role: string; content: string }[];
let answer: (messages: Sent) => object = () => ({});
let gap = 0; // between the pieces of a reply, as a real model writes it
let asked: Sent[] = [];
registerProvider({
  name: 'script',
  async chat(_m: string, messages: Sent) { asked.push(messages); const text = JSON.stringify(answer(messages)); return { text, toolCalls: [], stop: 'end' as const, provider: 'script', model: 'any', message: { role: 'assistant' as const, content: text, toolCalls: [] } }; },
  async *stream(_m: string, messages: Sent, o: { signal?: AbortSignal }) {
    asked.push(messages);
    for (const piece of JSON.stringify(answer(messages)).match(/[\s\S]{1,12}/g) ?? []) { if (gap) await pause(gap); if (o.signal?.aborted) throw new Error('aborted'); yield piece; }
  },
} as never);

const pause = (ms = 30) => new Promise((r) => setTimeout(r, ms));
/** What was said on the call, each answer as one line. */
async function phone(o: { direction?: 'inbound' | 'outbound'; purpose?: 'intake' | 'signup'; user?: string } = {}) {
  const said: string[] = [''], parts: { text: string; at: number }[] = [];
  let ended = false;
  const ws = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, close() {}, send(s: string) {
    const m = JSON.parse(s);
    if (m.type === 'end') ended = true;
    if (m.type !== 'text') return;
    if (m.token) parts.push({ text: m.token, at: Date.now() });
    said[said.length - 1] += m.token;
    if (m.last) said.push('');
  } });
  handleRelaySocket(ws as never);
  const id = o.purpose === 'signup' ? recordCall({ direction: 'inbound', purpose: 'signup' }) : recordCall({ direction: o.direction ?? 'outbound', purpose: 'intake', userId: o.user ?? OWNER_ID });
  const send = (m: unknown) => ws.emit('message', JSON.stringify(m));
  send({ type: 'setup', customParameters: { pass: issueRelayPass(id) } });
  await pause(10);
  const last = () => said.filter(Boolean).at(-1)?.trim() ?? '';
  return { id, parts, last, over: () => ended, key: async (digit: string) => { send({ type: 'dtmf', digit }); await pause(); return last(); }, hangUp: async () => { ws.readyState = 3; ws.emit('close'); await pause(); },
    start: (voicePrompt: string) => send({ type: 'prompt', voicePrompt, last: true }), say: async (voicePrompt: string, wait = 40) => { send({ type: 'prompt', voicePrompt, last: true }); await pause(wait); return last(); } };
}
const tasks = () => all<{ id: string; prompt: string; source: string }>('SELECT id, prompt, source FROM tasks ORDER BY rowid');
const written = () => recentChat(OWNER_ID, { limit: 50 }).filter((s) => s.role === 'assistant' && s.channel !== 'voice').map((s) => s.text);

beforeEach(() => { for (const t of ['asks', 'chat', 'jobs', 'outbox', 'goal_links', 'goals', 'calls']) run(`DELETE FROM ${t}`); run('DELETE FROM approvals'); run('DELETE FROM tasks'); run("DELETE FROM kv WHERE key LIKE 'demo:%' OR key LIKE 'asked-from:%'"); answer = () => ({}); gap = 0; asked = []; });

/* ── Speaking while the answer is written ── */

test('sentences come out as soon as they are complete, whatever the pieces', () => {
  const text = 'I\'ll tell Dr. Rao: "It hurts. A lot." At 9 p.m. sharp\u0905! Okay';
  for (const size of [1, 3, 200]) {
    const s = new Saying('say'), out: string[] = [];
    for (const p of JSON.stringify({ kind: 'do', say: text, tasks: [{ prompt: 'x' }] }).match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))!) out.push(...s.push(p));
    assert.deepEqual(out, ['I\'ll tell Dr. Rao: "It hurts. A lot."', 'At 9 p.m. sharp\u0905!', 'Okay']);
    assert.equal(s.whole, text);
    assert.deepEqual(s.before(), { kind: 'do' });
    assert.ok(s.complete);
  }
});

test('Agent-O-Phone starts talking after its first sentence, and the work follows', async () => {
  answer = () => ({ kind: 'do', say: 'Sure, milk it is. I\'ll put it on your list.', tasks: [{ prompt: 'Add milk to my shopping list' }] });
  gap = 12;
  const c = await phone(), at = Date.now();
  assert.match(await c.say('Add milk to my list please', 350), /^Sure, milk it is\. I'll put it on your list\. .*(anything|something) else/i);
  assert.ok(c.parts[0]!.at - at < c.parts[1]!.at - at, 'said in parts');
  assert.deepEqual(tasks().map((t) => t.prompt), ['Add milk to my shopping list']);
  const lines = JSON.parse(getCall(c.id)!.transcript_json) as { role: string; text: string; ms?: number }[];
  assert.equal(lines.filter((l) => l.role === 'assistant').length, 1, 'one line in the transcript');
  assert.ok(lines.at(-1)!.ms! >= 12, 'with how long they waited');
  await c.hangUp();
});

test('what was promised aloud is done even if they hang up or the rest of the answer is lost', async () => {
  answer = () => ({ kind: 'do', say: "I'll add eggs.", tasks: [{ prompt: 'Add eggs to my shopping list' }] });
  gap = 15;
  const c = await phone();
  c.start('Add eggs to the list');
  for (let i = 0; i < 40 && !c.parts.length; i++) await pause(10);
  await c.hangUp();
  await pause(200);
  assert.deepEqual(tasks().map((t) => t.prompt), ['Add eggs to my shopping list'], 'once, not twice');
});

test('talking over an answer that has not started joins both halves', async () => {
  answer = (m) => ({ kind: 'do', say: 'Okay, will do.', tasks: [{ prompt: m.at(-1)!.content }] });
  gap = 25;
  const c = await phone();
  c.start('Email Sam');
  await pause(30);
  await c.say('that I will be late on Friday', 400);
  assert.deepEqual(tasks().map((t) => t.prompt), ['Email Sam that I will be late on Friday']);
  assert.equal(c.parts.filter((p) => /will do/.test(p.text)).length, 1);
  await c.hangUp();
});

test("Agent-O-Phone's own offer of more help is not said twice, and what it can't answer it checks at once", async () => {
  answer = () => ({ kind: 'talk', say: 'You have bread on it. Anything else I can do?', answered: true });
  const c = await phone();
  assert.equal((await c.say('What is on my list?')).match(/anything else|something else/gi)?.length, 1);
  answer = () => ({ kind: 'look_up', say: 'Let me see what is on your calendar.', look_up: 'What is on my calendar tomorrow?' });
  assert.match(await c.say('What is on my calendar tomorrow?'), /^(One moment|Let me have a look|Give me a second)/);
  assert.equal(tasks().length, 1);
  await c.hangUp();
});

test('a needless question after a task is left out, a needed one is asked', async () => {
  answer = () => ({ kind: 'do', say: "I'll write to her. Just confirming: the same subject?", tasks: [{ prompt: 'Email priya@acme.example' }] });
  const c = await phone();
  assert.match(await c.say('Email her the same for next Friday'), /^I'll write to her\. (Is there )?anything else/i);
  answer = () => ({ kind: 'do', say: 'Just confirming: the same subject?', tasks: [{ prompt: 'Email sam@acme.example' }] });
  assert.match(await c.say('And to Sam'), /^Okay, I'm on it\./);
  answer = () => ({ kind: 'do', say: 'Happy to. For how many people?' });
  assert.equal(await c.say('Book a table'), 'Happy to. For how many people?');
  answer = () => ({ kind: 'do', say: 'For how many people?' });
  assert.equal(await c.say('Book a table'), 'For how many people?');
  assert.equal(tasks().length, 2, 'nothing is done before the answer');
  await c.hangUp();
});

/* ── One conversation, wherever it goes on ── */

test('hanging up in the middle loses nothing', async () => {
  gap = 50;
  answer = () => ({ kind: 'do', say: 'Okay, soap.', tasks: [{ prompt: 'Add soap' }] });
  const c = await phone();
  c.start('Add soap to my shopping list');
  await pause(10);
  await c.hangUp();
  assert.deepEqual(tasks().map((t) => t.prompt), ['Add soap to my shopping list']);
  const half = await phone();
  half.start('Remind me on Monday to');
  await pause(10);
  await half.hangUp();
  assert.equal(getTask(tasks()[1]!.id)!.status, 'waiting_answer', 'half a sentence is not done');
  assert.match(written().at(-1)!, /cut off.*"Remind me on Monday to"/);
  answer = () => ({ new_request: false });
  await handleUserMessage(OWNER_ID, 'call the bank', [], 'whatsapp');
  assert.equal(tasks()[1]!.prompt, 'Remind me on Monday to call the bank');
  const bye = await phone();
  bye.start('Okay thanks');
  await bye.hangUp();
  assert.equal(tasks().length, 2);
});

test('a question they did not get to answer on the call is asked in writing', async () => {
  answer = () => ({ kind: 'do', say: 'Okay, a table.', tasks: [{ prompt: 'Book a table' }] });
  const c = await phone();
  await c.say('Book a table for Friday.');
  const [t] = tasks();
  askAboutTask(t!.id, 'For how many people?');
  assert.ok(askOnCall(OWNER_ID, t!.id, 'For how many people?'));
  assert.match(await c.say("That's all, thanks. Bye."), /Goodbye/, 'which is not an answer');
  await c.hangUp();
  assert.match(written().at(-1)!, /For how many people\?/);
  assert.equal(getTask(t!.id)!.status, 'waiting_answer');
});

test('a question from the chat can be answered on a call', async () => {
  const t = createTask({ userId: OWNER_ID, prompt: 'Book a table', source: 'whatsapp' });
  askAboutTask(t.id, 'For how many people?');
  answer = (m) => { assert.match(m[0]!.content, /still wait for the answer: "For how many people\?"/); return { kind: 'answer', say: 'Great, four it is.' }; };
  const c = await phone();
  assert.match(await c.say("Oh, there'll be four of us."), /four it is/);
  assert.match(getTask(t.id)!.prompt, /four of us/);
  assert.equal(tasks().length, 1);
  await c.hangUp();
});

test('what they type during a call is part of the talk; a stranger with their caller ID gets none of it', async () => {
  heardOnWhatsApp(OWNER_ID);
  answer = (m) => (/typed in the chat/.test(m.at(-1)!.content) ? { kind: 'do', say: "Got it, I'll write to Priya there.", tasks: [{ prompt: 'Email priya@acme.example that I am late' }] } : { kind: 'talk', say: "Sure. What's Priya's address?" });
  const c = await phone();
  await c.say("Email Priya that I'm late. I'll text you the address.");
  assert.equal(await handleUserMessage(OWNER_ID, 'priya@acme.example', [], 'whatsapp'), null);
  await pause();
  assert.match(c.last(), /write to Priya there/);
  assert.deepEqual(tasks().map((t) => [t.prompt, t.source]), [['Email priya@acme.example that I am late', 'voice']]);
  await handleUserMessage(OWNER_ID, 'YES', [], 'whatsapp');
  assert.equal(tasks().length, 1, 'commands and answers in the chat work as always');
  await c.hangUp();
  const faked = await phone({ direction: 'inbound' });
  await handleUserMessage(OWNER_ID, 'add zebramilk to my list', [], 'whatsapp');
  assert.ok(!faked.parts.length);
  assert.equal(tasks().at(-1)!.source, 'whatsapp');
  mentionOnCall(OWNER_ID, 'Zebramilk is on your list.');
  assert.ok(!faked.parts.length, 'nor is a result of the chat said there');
  await faked.hangUp();
});

test('the greeting carries on from the chat, and what was said is known on the call', async () => {
  const hello = async (more = {}) => /welcomeGreeting="([^"]*)"/.exec((await app.inject({ method: 'POST', url: '/voice/inbound', payload: new URLSearchParams({ From: '+15550000001', CallSid: `CA${Math.random()}`, ...more }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } })).body)![1]!;
  assert.match(await hello({ StirVerstat: 'TN-Validation-Passed-A' }), /What can I do|how can I help|need/i);
  note(OWNER_ID, 'user', "Neha's flight is AI 302", 'whatsapp');
  assert.ok(justChatting(OWNER_ID));
  assert.match(await hello({ StirVerstat: 'TN-Validation-Passed-A' }), /got our messages here/);
  assert.doesNotMatch(await hello(), /messages/, 'not to a number that may be faked');
  let facts = '';
  answer = (m) => { facts = m[0]!.content; return { kind: 'talk', say: 'AI 302.', answered: true }; };
  const c = await phone();
  await c.say('Which flight was that?');
  assert.match(facts, /User: Neha's flight is AI 302/);
  await c.hangUp();
  assert.match(asLines(recentChat(OWNER_ID)), /User \(by phone\): Which flight was that\?/, 'and the chat knows what was said on the phone');
  for (const g of [greeting.carryOn('Asha', 'Elio'), greeting.returned('Asha', 'Elio'), greeting.carryOn('Asha', 'Max')]) assert.match(g, /AI assistant/);
});

test('calling back after a missed call goes straight to what it was about', async () => {
  const a = await createApproval({ userId: OWNER_ID, summary: 'x', action: { type: 'send_email', payload: { to: ['sam@acme.example'], subject: 'Hi', body: 'Hello there' } }, expires_in: 3600, options: ['approve', 'edit', 'cancel'] } as never);
  assert.ok(!triedToReach(OWNER_ID));
  const missed = recordCall({ direction: 'outbound', purpose: 'approval', userId: OWNER_ID, approvalId: a.id });
  run("UPDATE calls SET status = 'no-answer' WHERE id = ?", missed);
  assert.ok(triedToReach(OWNER_ID));
  const c = await phone({ direction: 'inbound' });
  assert.match(await c.say('Yes please'), /call you right back/);
  assert.equal(getApproval(a.id)!.status, 'pending', 'that yes is only to being called');
  assert.match(one<{ p: string }>("SELECT payload_json p FROM jobs WHERE kind = 'call.back'")!.p, /"waiting":true/);
  await c.hangUp();
});

test('a yes on the call is remembered as settled, not as a new request', async () => {
  const a = await createApproval({ userId: OWNER_ID, summary: 'x', action: { type: 'send_email', payload: { to: ['sam@acme.example'], subject: 'Hi', body: 'Hello there' } }, expires_in: 3600, options: ['approve', 'edit', 'cancel'] } as never);
  const c = await phone();
  c.start('Approve');
  for (let i = 0; i < 40 && !/Say approve/i.test(c.last()); i++) await pause(25);
  c.start('Approve');
  for (let i = 0; i < 80 && getApproval(a.id)!.status === 'calling'; i++) await pause(25); // signing takes a moment on a busy computer
  await pause(60);
  assert.equal(getApproval(a.id)!.status, 'approved');
  let seen: Sent = [];
  answer = (m) => { seen = m; return { kind: 'talk', say: "I'll write to Priya at acme dot com now.", answered: true }; };
  assert.match(await c.say('And how are you?'), /^I'll write to Priya now\./, 'an address is never read out by AI');
  assert.ok(seen.some((m) => m.role === 'assistant' && /You said yes to this on the call.*sam@acme\.example/.test(m.content)));
  assert.ok(!seen.some((m) => m.role === 'user' && /sam@acme/.test(m.content)));
  assert.match(await c.say('No, thanks.'), /Goodbye/);
  await c.hangUp();
});

test('they thought of something while Agent-O-Phone said goodbye', async () => {
  const c = await phone();
  assert.match(await c.say("That's all"), /Goodbye/);
  answer = () => ({ kind: 'do', say: 'Okay, bread too.', tasks: [{ prompt: 'Add bread' }] });
  assert.match(await c.say('Oh wait, add bread to my list'), /bread too/);
  assert.ok(!c.over());
  await c.say('Goodbye');
  assert.equal(await c.say('thanks'), 'Okay. I\'ll message you when it\'s done. Goodbye!', 'a last thank you is not a new request');
  await c.hangUp();
});

test('answers go back to where they wrote, and only there', async () => {
  const mail = { by: 'email', inbox: 'agent-o-phone@mail.invalid', message: 'm1' } as const;
  await answerMessage(mail, OWNER_ID, 'What is on my calendar tomorrow?', [], 'email');
  await answerMessage({ by: 'sms' }, OWNER_ID, 'And on Friday?', [], 'sms');
  await answerMessage(undefined, OWNER_ID, 'And on Sunday?', [], 'whatsapp');
  assert.deepEqual(tasks().map((t) => whereAsked(t.id)?.by), ['email', 'sms', undefined]);
  await answeringOn(OWNER_ID, undefined, async () => askedFrom(tasks()[0]!.id));
  assert.equal(whereAsked(tasks()[0]!.id), undefined, 'the talk about it moved');
  assert.equal(whereAsked('tsk_none'), undefined);
  await answerMessage(mail, OWNER_ID, 'And next week?', [], 'email');
  mails.length = 0;
  await deliverResult(OWNER_ID, tasks().at(-1)!.id, 'message', 'You have two things.', 'Monday: dentist at 4.\nTuesday: lunch.');
  assert.deepEqual([mails.length, mails[0]!.answers, mails[0]!.to], [1, 'm1', ['owner@mail.invalid']], 'one reply, in the same conversation, to their own address');
  assert.match(mails[0]!.text, /^You have two things\.\n\nMonday: dentist at 4\.\nTuesday: lunch\.\n\n--\nElio, your AI assistant$/);
});

test('"call me" means now only when it says so', () => {
  for (const s of ['call me', 'Call me back please', 'can you call me now?', 'Call me about the dentist', 'Agent-O-Phone, please call me']) assert.ok(wantsACall(s), s);
  for (const s of ['call me tomorrow at 9', "call me when it's done", 'call me at 6 pm', 'call me in 10 minutes', 'call me Raj', 'call me a cab', 'call me if the price drops', 'Call me every morning']) assert.ok(!wantsACall(s), s);
});

/* ── The demo ── */

test('it is known when someone asks to be shown', () => {
  for (const s of ['Show me what you can do', "I'd like to see a demo please.", 'demo', 'how does it work?', 'Can you show me how this works']) assert.ok(asksForDemo(s), s);
  for (const s of ['show me', 'What can you do?', 'yes, show me']) assert.ok(wantsToSee(s), s);
  for (const s of ['Show me my calendar', 'Send the demo to Priya', 'book a tour of the museum', 'how does the dishwasher work', 'my name is Demi', 'what can you do about my bill']) assert.ok(!wantsToSee(s), s);
});

const PLAY = (m: Sent) => (/From the transcript, tell Sam/.test(m[0]!.content) ? { summary: 'Mum says she took her medicine.' } : /short email/.test(m[0]!.content) ? { email: "Hi Priya, can we move Friday's lunch to two? Thanks, Sam." } : m.length > 3 ? { stop: false, help: false, say: 'Lovely, have a good day!', end: true } : { stop: false, help: false, say: 'Good to hear! Did you take your medicine today?', end: false });

test('a stranger plays the demo, says yes in it, and nothing real happens', async () => {
  answer = PLAY;
  const users = one<{ n: number }>('SELECT COUNT(*) n FROM users')!.n;
  const hidden = await phone({ purpose: 'signup' });
  assert.match(await hidden.say('Yes please'), /all pretend.*Good morning! I'm Elio, Sam's AI assistant/);
  assert.match(await hidden.say("I'm fine, thank you"), /Did you take your medicine/);
  assert.match(await hidden.say('Yes, with breakfast'), /Mum says she took her medicine.*Hi Priya.*Say approve/);
  assert.match(await hidden.say('Make it two instead'), /to two\?.*new yes/);
  assert.match(await hidden.key('1'), /Approved!.*code/);
  assert.deepEqual([all('SELECT 1 FROM approvals').length, tasks().length, all("SELECT 1 FROM jobs").length, one<{ n: number }>('SELECT COUNT(*) n FROM users')!.n], [0, 0, 0, users]);
  await hidden.hangUp();
});

test('someone who has an account can see it too, and goes on with the call after it', async () => {
  answer = PLAY;
  const c = await phone();
  assert.match(await c.say('Show me what you can do'), /all pretend/);
  assert.match(await c.say('skip'), /Say approve/);
  assert.match(await c.say('No, cancel'), /nothing happens.*what can I do for you/i);
  answer = () => ({ kind: 'do', say: 'Okay, milk.', tasks: [{ prompt: 'Add milk' }] });
  await c.say('Add milk to my list');
  assert.equal(tasks().length, 1);
  await c.hangUp();
});

test('the demo has a limit for one number and for everyone', () => {
  for (let i = 0; i < 5; i++) { assert.ok(demoLeft('+1555')); countDemo('+1555'); }
  assert.ok(!demoLeft('+1555'));
  assert.ok(demoLeft('+1556'));
  for (let i = 0; i < 40; i++) countDemo(`+16${i}`);
  assert.ok(!demoLeft('+1556'));
});
