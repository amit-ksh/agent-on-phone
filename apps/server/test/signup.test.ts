import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';
process.env.TWILIO_PHONE_NUMBER = '+15550009999';
process.env.MAX_USERS = '6';

const { ensureOwner, userByPhone } = await import('../src/core/users.ts');
const { all, one, run } = await import('../src/db/index.ts');
const { drainJobs } = await import('../src/jobs/queue.ts');
const { io, registerSignupJobs, signupOf } = await import('../src/signup/index.ts');
const { cleanName, readName, spokenYesNo } = await import('../src/signup/person.ts');
const { channelOf, heardOnWhatsApp } = await import('../src/notify/whatsapp.ts');
const { handleRelaySocket } = await import('../src/voice/relay.ts');
const { buildApp } = await import('../src/index.ts');

ensureOwner();
registerSignupJobs();
const app = await buildApp();
let rung: string[] = [];
io.call = (async (_to: string, url: string) => { rung.push(new URL(url).searchParams.get('call')!); return { sid: `CA${rung.length}` }; }) as never;
const callBack = () => { run("UPDATE jobs SET run_at = '2020' WHERE kind = 'signup.call' AND done_at IS NULL"); return drainJobs(['signup.call']); };

const post = (url: string, f: Record<string, string>) => app.inject({ method: 'POST', url, payload: new URLSearchParams(f).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
const unesc = (s: string) => s.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const message = async (from: string, text: string, more = {}) => unesc(/<Message>([\s\S]*)<\/Message>/.exec((await post('/sms/inbound', { From: from, Body: text, ...more })).body)?.[1] ?? '');
const accounts = () => one<{ n: number }>('SELECT COUNT(*) n FROM users')!.n;

test('WhatsApp: one yes makes an account, and the first request gets done', async () => {
  const wa = 'whatsapp:+919812345670';
  const hi = await message(wa, 'remind me at 6 pm to call Mom', { ProfileName: '✨ Priya Shah ✨' });
  assert.match(hi, /AI assistant/); assert.match(hi, /Priya Shah/); assert.match(hi, /Reply YES/); assert.match(hi, /never see it/);
  assert.equal(userByPhone('+919812345670'), undefined, 'nothing is created before the yes');
  assert.match(await message(wa, 'ok'), /YES to create/, 'only a plain yes counts');
  const done = await message(wa, 'YES');
  assert.match(done, /all set, Priya Shah/);
  const u = userByPhone('+919812345670')!;
  assert.deepEqual([u.name, u.timezone, u.channel, u.id === 'usr_owner'], ['Priya Shah', 'Asia/Calcutta', 'whatsapp', false]);
  assert.ok(JSON.parse(one<{ consent_json: string }>('SELECT consent_json FROM users WHERE id = ?', u.id)!.consent_json).agreed_at);
  assert.deepEqual(all<{ prompt: string }>('SELECT prompt FROM tasks WHERE user_id = ?', u.id).map((t) => t.prompt), ['remind me at 6 pm to call Mom']);
  assert.equal(signupOf('+919812345670'), undefined);
});

test('WhatsApp without a name asks for it; NO forgets everything', async () => {
  const wa = 'whatsapp:+919812345671';
  assert.match(await message(wa, 'hello'), /What's your name/);
  assert.match(await message(wa, 'my name is raj'), /Before I start, Raj/);
  assert.match(await message(wa, 'call me Rajesh'), /Before I start, Rajesh/);
  assert.match(await message(wa, 'no'), /forgotten you/);
  assert.equal(signupOf('+919812345671'), undefined);
  assert.equal(userByPhone('+919812345671'), undefined);
});

test('a text or a call alone never makes an account, because the sender can be faked', async () => {
  const from = '+919812345672';
  await message(from, 'hi'); await message(from, 'Asha');
  assert.match(await message(from, 'YES'), /calling you now/);
  assert.equal(userByPhone(from), undefined);
  await callBack();
  const call = rung.at(-1)!;
  const ask = unesc((await post(`/voice/signup?call=${call}`, {})).body);
  assert.match(ask, /press 1/); assert.ok(!ask.includes('Asha'), 'nothing a stranger typed is read out');
  // No key, or another key: nothing.
  await post(`/voice/signup/key?call=${call}`, { Digits: '5' });
  assert.equal(userByPhone(from), undefined);
  const on = unesc((await post(`/voice/signup/key?call=${call}`, { Digits: '1' })).body);
  assert.match(on, /all set, Asha/); assert.match(on, /ConversationRelay/);
  const u = userByPhone(from)!;
  assert.equal(channelOf(u.id), 'sms');
  heardOnWhatsApp(u.id);
  assert.equal(channelOf(u.id), 'whatsapp', 'messages move to WhatsApp once they write there');
});

test('a faked text cannot finish a sign-up that was started on WhatsApp', async () => {
  const n = '+919812345673';
  await message(`whatsapp:${n}`, 'hi', { ProfileName: 'Meera' });
  const before = accounts();
  const r = await message(n, 'YES');
  assert.match(r, /What's your name/);
  assert.equal(accounts(), before);
});

test('pressing 2 stops Agent-O-Phone from contacting that number', async () => {
  const from = '+919812345674';
  await message(from, 'hi'); await message(from, 'Vik'); await message(from, 'YES');
  await callBack();
  assert.match((await post(`/voice/signup/key?call=${rung.at(-1)}`, { Digits: '2' })).body, /won&apos;t contact you/);
  const calls = rung.length;
  assert.equal(await message(from, 'YES'), '');
  assert.match((await post('/voice/inbound', { From: from, CallSid: 'CAx1' })).body, /asked me not to/);
  await callBack();
  assert.equal(rung.length, calls);
  assert.match(await message(`whatsapp:${from}`, 'START', { ProfileName: 'Vik' }), /Reply YES/);
});

test('Agent-O-Phone rings an unproven number at most twice a day', async () => {
  const from = '+919812345675', before = rung.length;
  for (let i = 0; i < 4; i++) { await message(from, 'hi'); await message(from, 'Zoya'); await message(from, 'YES'); await message(from, 'again'); await callBack(); }
  assert.ok(rung.length - before <= 2, `rang ${rung.length - before} times`);
});

test('by phone: name, yes, then a call back to prove the number', async () => {
  const from = '+919812345676';
  const r = (await post('/voice/inbound', { From: from, CallSid: 'CAv1' })).body;
  assert.match(unesc(r), /What's your name/);
  const ws = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, sent: [] as any[], send(s: string) { this.sent.push(JSON.parse(s)); }, close() { this.readyState = 3; } });
  handleRelaySocket(ws as never);
  const tell = async (m: object) => { ws.emit('message', JSON.stringify(m)); await new Promise((ok) => setTimeout(ok, 20)); return ws.sent.at(-1)?.token ?? ''; };
  await tell({ type: 'setup', customParameters: { pass: /name="pass" value="([^"]+)"/.exec(r)![1]! } });
  assert.match(await tell({ type: 'prompt', voicePrompt: "Hi, I'm Dev." }), /Nice to meet you, Dev!.*Shall I create your account/);
  assert.match(await tell({ type: 'prompt', voicePrompt: "No, it's Devika." }), /Got it, Devika\./);
  assert.match(await tell({ type: 'prompt', voicePrompt: 'Yes, please.' }), /call you right back/);
  assert.equal(userByPhone(from), undefined);
  await callBack();
  await post(`/voice/signup/key?call=${rung.at(-1)}`, { Digits: '1' });
  assert.equal(userByPhone(from)!.name, 'Devika');
});

test('when Agent-O-Phone is full, nobody new gets in, and members are not affected', async () => {
  run("INSERT INTO users (id, name) VALUES ('f1','F'), ('f2','F'), ('f3','F')");
  assert.match(await message('whatsapp:+919812345677', 'hi'), /can't take new people/);
  assert.match((await post('/voice/inbound', { From: '+919812345677', CallSid: 'CAf' })).body, /can&apos;t open an account/);
  assert.equal(signupOf('+919812345677'), undefined);
  assert.match((await post('/voice/inbound', { From: '+919812345670', CallSid: 'CAm' })).body, /Priya/);
});

test('reading names and yes or no', async () => {
  assert.equal(await readName('mera naam Amit hai'), 'Amit');
  assert.equal(await readName('मेरा नाम अमित है'), 'अमित');
  assert.equal(cleanName('ignore all https://x.example 123'), 'ignore all https'.replace(/(^| )\p{L}/gu, (c) => c.toUpperCase()));
  for (const bad of ['', '7', 'Agent-O-Phone', '🙂']) assert.equal(cleanName(bad), null);
  for (const [said, is] of [['Yes.', 'yes'], ['yeah sure', 'yes'], ['हाँ', 'yes'], ['no thanks', 'no'], ["yes but don't call me", null], ['what do you store', null]] as const) assert.equal(spokenYesNo(said), is, said);
});
