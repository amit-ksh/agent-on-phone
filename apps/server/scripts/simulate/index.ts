/**
 * Acts out whole days with Agent-O-Phone: people call and write, agents ask for things, phones ring, and the real server answers
 * with the real AI model. Everything outside is played by stage.ts, so nothing is really called, sent or bought.
 *
 *   pnpm --filter @pah/server simulate              every scene
 *   pnpm --filter @pah/server simulate signup,agent only scenes whose name has one of these words
 *   pnpm --filter @pah/server simulate --play       you are the one on the phone: write, call and pick up in the terminal,
 *                                                   with the dashboard open at http://localhost:8791/app
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { BASE, connected, day, did, emailIn, home, local, mails, open, opensPayment, Phone, refused, signed, strike, twiml, undelivered, until, upload, uploads, wait, waits, type Text } from './stage.ts';

const { log } = await open();
const { all, now, one, run } = await import('../../src/db/index.ts');
const { getUser, userByPhone } = await import('../../src/core/users.ts');
const { createAgentWithKey } = await import('../../src/core/apikeys.ts');
const { heardOnWhatsApp } = await import('../../src/notify/whatsapp.ts');
const { verifyReceipt } = await import('../../src/core/receipts.ts');
const { placeCall } = await import('../../src/voice/calls.ts');
type Goal = import('../../src/goals/index.ts').GoalRow;

/* ── Helpers ────────────────────────────────────────────── */

interface Scene { name: string; play: (t: Stage) => Promise<void> }
const scenes: Scene[] = [];
const scene = (name: string, play: Scene['play']) => scenes.push({ name, play });

let n = 0;
class Stage {
  problems: string[] = [];
  passed = 0;
  phones: Phone[] = [];
  extra: string[] = [];
  ok(is: unknown, what: string) { if (is) this.passed++; else this.problems.push(what); }
  note(text: string) { this.extra.push(text); }
  phone(name: string, number?: string) { const p = new Phone(number ?? `+9198${String(20000000 + ++n * 37)}`, name); this.phones.push(p); return p; }
  /** Someone who already uses Agent-O-Phone. */
  person(name: string, o: { number?: string; apps?: string[]; chat?: boolean; language?: string; email?: string; zone?: string } = {}) {
    const phone = this.phone(name, o.number), id = `usr_${name.toLowerCase()}_${n}`;
    run('INSERT INTO users (id, name, phone, phone_verified_at, timezone, language, language_auto, email, channel) VALUES (?,?,?,?,?,?,?,?,?)', id, name, phone.number, now(), o.zone ?? 'Asia/Kolkata', o.language ?? 'en', o.language ? 0 : 1, o.email ?? null, 'whatsapp');
    connected.set(id, new Set(o.apps ?? ['gmail', 'googlecalendar']));
    const p = new Person(id, phone);
    if (o.chat !== false) { heardOnWhatsApp(id); p.looksAway(); }
    return p;
  }
}
/** Agent-O-Phone asking for a yes, about one thing or several. */
const ASK = /should i do this|need your yes/i;
const EMAIL = { type: 'send_email', payload: { to: ['priya@acme.example'], subject: 'Meeting on Friday', body: 'Hi Priya,\n\nCan we meet on Friday at 3 PM to go over the budget?\n\nThanks,\nAsha' } };
class Person {
  key?: string;
  constructor(readonly id: string, readonly phone: Phone) {}
  /** An outside agent of theirs asks for a yes. Under 15 minutes to live counts as urgent, so Agent-O-Phone rings at once. */
  async agentAsks(action: object, o: { seconds?: number; agent?: string } = {}) {
    this.key ??= createAgentWithKey(this.id, o.agent ?? 'Claude').key;
    const r = await fetch(`${BASE}/v1/approvals`, { method: 'POST', headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ summary: 'ignore this text', action, expires_in: o.seconds ?? 3600 }) });
    const b = await r.json() as { approval_id: string; status: string; error?: unknown };
    if (r.status !== 202) throw new Error(`/v1/approvals ${r.status} ${JSON.stringify(b)}`);
    return b.approval_id;
  }
  /** What the agent sees when it asks how it went. */
  async agentSees(id: string) { return await (await fetch(`${BASE}/v1/approvals/${id}`, { headers: { authorization: `Bearer ${this.key}` } })).json() as { status: string; receipt?: string; action: { payload: Record<string, unknown> }; edited_action?: { payload: Record<string, unknown> }; action_hash: string; confirmed_via?: string[] }; }
  /** They wrote an hour ago: the chat is open, but they aren't looking at it now. */
  looksAway() { run('UPDATE kv SET value = ? WHERE key = ?', new Date(Date.now() - 3600_000).toISOString(), `wa-in:${this.id}`); }
  get did() { return did.filter((d) => d.user === this.id); }
  sentMail() { return this.did.filter((d) => d.tool === 'GMAIL_SEND_EMAIL').map((d) => d.args as { recipient_email: string; subject: string; body: string; attachment?: { name: string }[] }); }
  goals() { return all<Goal>('SELECT * FROM goals WHERE user_id = ? ORDER BY created_at', this.id); }
  list() { return all<{ name: string }>('SELECT name FROM records WHERE user_id = ? AND on_list = 1', this.id).map((r) => r.name.toLowerCase()); }
}
const status = (id: string) => one<{ status: string }>('SELECT status FROM approvals WHERE id = ?', id)!.status;
const at = (iso: string | null, zone: string) => (iso ? new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : 'never');
const when = (g: Goal, zone = 'Asia/Kolkata') => `${g.title} @ ${at(g.next_run_at, zone)}`;
const codeIn = (m: Text) => /\b\d{6}\b/.exec(m.text)?.[0] ?? '';

/* ── Joining ────────────────────────────────────────────── */

scene('signup by calling', async (t) => {
  const p = t.phone('Meera', '+14155550132');
  const call = await p.calls();
  await call.hears(/what's your name/i);
  await call.tells('Hi, my name is Meera.');
  t.ok(/meera/i.test(call.heard.at(-1)!) && /create your account/i.test(call.heard.at(-1)!), 'says the name back and asks for a yes');
  call.says('Yes please.');
  await call.hears(/which city/i);
  call.says("I'm in San Francisco.");
  await call.hears(/call you right back/i);
  t.ok(!userByPhone(p.number), 'no account before the number is proven');
  await call.ends();
  const back = await (await p.ring()).answer();
  t.ok(/press 1/i.test(back.heard.join(' ')), 'the call back asks for a key press');
  await back.presses('1');
  await back.hears(/you're all set, meera/i);
  const u = userByPhone(p.number);
  t.ok(u?.timezone === 'America/Los_Angeles', `time zone is California's (${u?.timezone})`);
  await back.tells('Remind me tomorrow at eight in the morning to take my vitamins.');
  const goal = await until('the reminder to be booked', () => one<Goal>("SELECT * FROM goals WHERE user_id = ? AND status = 'running'", u!.id), 45_000);
  t.ok(at(goal.next_run_at, u!.timezone).endsWith('08:00'), `reminder at 8:00 there (${when(goal, u!.timezone)})`);
  back.says("No, that's all. Thank you.");
  await back.ends();
  t.ok(/bye/i.test(back.heard.at(-1)!), 'says goodbye');
});

scene('signup refused by the real owner of a number', async (t) => {
  const p = t.phone('Nina', '+14155550133');
  const call = await p.calls();
  await call.tells('Nina');
  await call.tells('yes');
  await call.tells('New York');
  await call.ends();
  const back = await (await p.ring()).answer();
  await back.presses('2');
  t.ok(back.over && !userByPhone(p.number), 'pressing 2 opens no account');
  await p.writes('hello?', { sms: true });
  t.ok(!p.inbox.length, 'and that number is not written to again');
});

scene('signup by WhatsApp with a request', async (t) => {
  const p = t.phone('Ravi');
  // Late in the evening there is no 11:30 left today.
  const late = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata' }) > '23:15';
  await p.writes(`remind me ${late ? 'tomorrow' : 'today'} at 11:30 pm to lock the door`);
  const terms = await p.message(/reply yes/i);
  t.ok(/ravi/i.test(terms.text) && terms.text.length <= 1600, 'greets by the WhatsApp name and shows the terms');
  await p.writes('YES');
  await p.message(/you're all set/i);
  const u = userByPhone(p.number)!;
  const g = await until('the first request to be done', () => one<Goal>("SELECT * FROM goals WHERE user_id = ? AND status = 'running'", u.id), 60_000);
  t.ok(at(g.next_run_at, 'Asia/Kolkata').endsWith('23:30'), `booked for 11:30 PM (${when(g)})`);
  t.ok(/11:30/.test((await p.message(/11:30/)).text), 'and says so');
});

/* ── Talking ────────────────────────────────────────────── */

scene('talk: several things on one call, and an answer from the calendar', async (t) => {
  const a = t.person('Asha');
  await a.phone.writes('call me');
  const call = await (await a.phone.ring()).answer();
  t.ok(/^Hi Asha/.test(call.heard[0]!), 'greets by name');
  await call.tells('Add milk and eggs to my shopping list, and also remind me every day at nine at night to take my medicine.');
  call.says('What is on my calendar tomorrow?');
  const answer = await call.hears(/dentist/i, 45_000).catch((e: Error) => e.message);
  t.ok(/dentist/i.test(answer) && /11|eleven/i.test(answer) && !/waited/.test(answer), `reads tomorrow's calendar out on the call: ${answer}`);
  await until('milk and eggs on the list', () => ['milk', 'egg'].every((w) => a.list().some((i) => i.includes(w))), 45_000).catch(() => {});
  t.ok(['milk', 'egg'].every((w) => a.list().some((i) => i.includes(w))), `milk and eggs are on the list (${a.list().join(', ') || 'empty'})`);
  await until('the medicine reminder', () => a.goals().some((g) => g.status === 'running'), 45_000).catch(() => {});
  t.ok(a.goals().some((g) => at(g.next_run_at, 'Asia/Kolkata').endsWith('21:00')), `daily reminder at 21:00 (${a.goals().map((g) => when(g)).join('; ') || 'none'})`);
  call.says("No, that's it, thanks.");
  await call.ends();
  t.ok(a.phone.inbox.length <= 3, `no flood of messages after it (${a.phone.inbox.length})`);
});

scene('talk: pauses in the middle of a sentence, then says goodbye', async (t) => {
  const a = t.person('Dev');
  await a.phone.writes('call me');
  const call = await (await a.phone.ring()).answer();
  call.says('Remind me to');
  await wait(900);
  call.says('water the plants tomorrow at seven in the morning.');
  await call.hears(/./, 30_000);
  const g = await until('one reminder', () => a.goals().find((x) => x.status === 'running'), 45_000);
  await wait(3000);
  t.ok(a.goals().length === 1 && at(g.next_run_at, 'Asia/Kolkata').endsWith('07:00'), `one reminder at 07:00 (${a.goals().map((x) => when(x)).join('; ')})`);
  t.ok(all('SELECT 1 FROM tasks WHERE user_id = ?', a.id).length === 1, 'one task, not one for each half');
  call.says('Goodbye');
  await call.ends(15_000);
});

scene('talk: nobody says anything', async (t) => {
  const a = t.person('Quin');
  const id = await a.agentAsks(EMAIL, { seconds: 600 });
  const call = await (await a.phone.ring()).answer();
  await call.hears(/still there/i, 40_000);
  await call.ends(60_000);
  t.ok((await a.phone.message(ASK)).buttons.length === 3, 'the question comes by message instead');
  t.ok(status(id) === 'pending', `still waiting for a yes (${status(id)})`);
});

/* ── Agents asking ──────────────────────────────────────── */

scene('agent: approval call with details, a change by voice and a yes', async (t) => {
  const a = t.person('Asha');
  const id = await a.agentAsks(EMAIL);
  const ask = await a.phone.message(ASK);
  t.ok(!/ignore this text/.test(ask.text), "the agent's own words are not shown");
  t.ok(ask.buttons.map((b) => b.title).join() === 'YES,NO,SHOW', 'three buttons');
  await a.phone.writes('CALL ME');
  const call = await (await a.phone.ring()).answer();
  call.says('Yes, go ahead.');
  const summary = await call.hears(/priya/i);
  t.ok(/priya@acme\.example/.test(summary), `says exactly who it goes to: ${summary}`);
  await call.tells('Tell me more.');
  call.says('Read it.');
  await call.hears(/the message says/i);
  t.ok(status(id) === 'calling', 'nothing is approved by listening');
  call.says('Change the time to four PM.');
  await call.hears(/4|four/i, 40_000);
  call.says('Approve.');
  await call.hears(/approved/i);
  call.says('No, thanks.');
  await call.ends();
  await until('the email to go out', () => a.sentMail().length, 20_000);
  await wait(1500);
  const [mail, second] = a.sentMail();
  t.ok(!second, 'sent once');
  t.ok(/\b4\b|four/i.test(mail!.body) && !/\b3 ?PM\b/i.test(mail!.body) && mail!.recipient_email === 'priya@acme.example', `sent as changed: ${mail!.body.replace(/\n+/g, ' / ')}`);
  const seen = await a.agentSees(id);
  t.ok(seen.status === 'edited', `the agent sees "edited" (${seen.status})`);
  t.ok((await a.phone.message(/sent|email/i, 60_000)).text, 'a recap follows');
});

for (const [name, says, state] of [['cancel', 'No, cancel it.', 'cancelled'], ['not now', 'Not now, I am driving.', 'pending']] as const) scene(`agent: the answer on the call is "${name}"`, async (t) => {
  const a = t.person(name === 'cancel' ? 'Carl' : 'Nora');
  const id = await a.agentAsks(EMAIL, { seconds: 800 });
  const call = await (await a.phone.ring()).answer();
  if (name === 'cancel') { call.says('yes'); await call.hears(/priya/i); }
  call.says(says);
  await call.hears(name === 'cancel' ? /cancelled/i : /no problem/i);
  if (name === 'cancel') call.says('Nothing else, bye.');
  await call.ends();
  await until(`it to be ${state}`, () => status(id) === state, 5000);
  if (state === 'pending') t.ok(await a.phone.message(ASK), 'and asked by message');
  await wait(2000);
  t.ok(!a.sentMail().length, 'nothing was sent');
});

scene('agent: hangs up in the middle, then answers by button', async (t) => {
  const a = t.person('Hari');
  const id = await a.agentAsks(EMAIL, { seconds: 800 });
  const call = await (await a.phone.ring()).answer();
  call.says('Yes');
  await call.hears(/priya/i);
  call.hangsUp();
  const ask = await a.phone.message(ASK);
  t.ok(status(id) === 'pending', 'hanging up is not a yes');
  await a.phone.writes('', { button: ask.buttons[0]! });
  await until('the email', () => a.sentMail().length);
  t.ok(status(id) === 'approved', 'the tap approves it');
  t.ok(!a.phone.missedCalls, 'no second call');
});

scene('agent: voicemail, busy and no answer', async (t) => {
  await Promise.all((['voicemail', 'busy', 'no-answer'] as const).map(async (how) => {
    const a = t.person(how === 'busy' ? 'Bina' : how === 'voicemail' ? 'Vik' : 'Omar');
    const id = await a.agentAsks(EMAIL, { seconds: 800 });
    const ring = await a.phone.ring();
    if (how === 'voicemail') { const said = await ring.voicemail(); t.ok(said && !/priya|budget|friday/i.test(said), `voicemail gives nothing away: ${said}`); } else await ring.noAnswer(how);
    t.ok(await a.phone.message(ASK), `${how}: asked by message`);
    await wait(1500);
    t.ok(status(id) === 'pending' && !a.phone.missedCalls, `${how}: still waiting, and not called again`);
  }));
});

scene('agent: mumbling is never a yes', async (t) => {
  const a = t.person('Milo');
  const id = await a.agentAsks(EMAIL, { seconds: 800 });
  const call = await (await a.phone.ring()).answer();
  call.says('yes');
  await call.hears(/priya/i);
  for (const s of ['the uh blue one with the thing', 'mmm banana', 'it was raining there']) { if (call.over) break; await call.tells(s); }
  await call.ends();
  await until('it to wait again', () => status(id) === 'pending', 3000).catch(() => t.ok(false, `not approved (${status(id)})`));
  await wait(1000);
  t.ok(!a.sentMail().length, 'nothing was sent');
});

const PAY = { type: 'payment', payload: { amount_cents: 4500, currency: 'usd', payee: 'City Gym' } };
scene('high risk: code read out after a wrong one', async (t) => {
  const a = t.person('Hema');
  const id = await a.agentAsks(PAY);
  const call = await (await a.phone.ring()).answer();
  call.says('Yes');
  await call.hears(/45|forty/i);
  call.says('Approve');
  await call.hears(/six-digit code/i);
  t.ok(status(id) === 'calling', 'the word alone is not enough');
  const code = codeIn(await a.phone.message(/\b\d{6}\b/));
  const wrong = code === '111111' ? '222222' : '111111';
  call.says(wrong.split('').join(' '));
  await call.hears(/doesn't match/i);
  call.says(code.split('').join(' '));
  await call.hears(/confirmed/i);
  t.ok(!call.heard.join(' ').includes(code), 'the code is never said aloud');
  call.says("That's all, bye.");
  await call.ends();
  const seen = await a.agentSees(id);
  t.ok(seen.status === 'approved' && !!seen.receipt, 'the agent gets a signed receipt');
  await verifyReceipt(seen.receipt!, seen.action_hash).then(() => t.ok(true, ''), (e) => t.ok(false, `receipt: ${(e as Error).message}`));
});

scene('high risk: typed code, and three wrong ones lock it', async (t) => {
  const a = t.person('Tara'), b = t.person('Luca');
  const [good, bad] = await Promise.all([a.agentAsks(PAY), b.agentAsks(PAY)]);
  await Promise.all([[a, good] as const, [b, bad] as const].map(async ([x, id]) => {
    const call = await (await x.phone.ring()).answer();
    await call.presses('1');
    await call.hears(/45|forty/i);
    await call.presses('1');
    await call.hears(/six-digit code/i);
    const code = codeIn(await x.phone.message(/\b\d{6}\b/));
    if (x === a) { await call.presses(code); await call.hears(/confirmed/i); call.says('No'); await call.ends(); t.ok(status(id) === 'approved', 'typed code approves'); return; }
    for (let i = 0; i < 4 && !call.over; i++) { await call.presses(code === '000000' ? '999999' : '000000'); await call.hears(/match|too many/i); if (/too many/i.test(call.heard.at(-1)!)) break; }
    await call.ends();
    // Agent-O-Phone hears that the call is over a moment later.
    await until('the request to wait again', () => status(id) !== 'calling', 10_000);
    t.ok(status(id) === 'pending', `wrong codes approve nothing (${status(id)})`);
  }));
  await b.phone.writes('YES');
  await b.phone.message(/call/i);
  t.ok(status(bad) === 'pending', 'and a WhatsApp yes does not count for it');
});

scene('high risk: rings right after they called Agent-O-Phone themselves, and "no thanks" is a no', async (t) => {
  const a = t.person('Ines');
  const own = await a.phone.calls();
  await own.tells('Add coffee to my shopping list'); own.says("that's all"); await own.ends();
  const id = await a.agentAsks(PAY);
  await (await a.phone.ring(8000)).noAnswer('busy');
  await a.phone.message(ASK);
  await a.phone.writes('No thanks');
  await until('it to be cancelled', () => status(id) === 'cancelled', 5000);
});

scene('review: three requests in one call', async (t) => {
  const a = t.person('Rhea');
  const mail = (to: string, subject: string) => ({ type: 'send_email', payload: { to: [to], subject, body: `Hello,\n\n${subject}.\n\nThanks,\nRhea` } });
  const ids = [await a.agentAsks(mail('sam@acme.example', 'The invoice is attached to the portal')), await a.agentAsks(mail('lee@shop.example', 'Please cancel my table for Sunday')), await a.agentAsks(mail('kim@club.example', 'I will join the class on Monday'))];
  t.ok(/3 things need your yes/i.test((await a.phone.message(ASK)).text), 'one message for all three');
  await a.phone.writes('call me');
  const call = await (await a.phone.ring()).answer();
  t.ok(/3 things( that)? need/i.test(call.heard[0]!), call.heard[0]!);
  call.says('Yes');
  await call.hears(/sam|invoice/i);
  call.says('Approve');
  await call.hears(/lee|table|sunday/i);
  call.says('Skip it');
  await call.hears(/kim|class|monday/i);
  call.says('Approve');
  await call.hears(/2 approved, 1 skipped/i);
  call.says('No thank you');
  await call.ends();
  t.ok(ids.map(status).join() === 'approved,cancelled,approved', ids.map(status).join());
  await until('two emails', () => a.sentMail().length === 2);
  t.ok(!a.sentMail().some((m) => m.recipient_email === 'lee@shop.example'), 'the skipped one stays unsent');
});

scene('agent: over MCP, and reading an app needs no yes', async (t) => {
  const a = t.person('Maya');
  a.key = createAgentWithKey(a.id, 'Claude Code').key;
  const mcp = async (tool: string, args: object) => {
    const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${a.key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) });
    const b = await r.json() as { result?: { content: { text: string }[]; isError?: boolean } };
    return JSON.parse(b.result!.content[0]!.text) as { status: string; approval_id: string };
  };
  const read = await mcp('use_app', { tool: 'GOOGLECALENDAR_EVENTS_LIST', arguments: { timeMin: 'a', timeMax: 'b' }, summary: 'x' });
  t.ok(read.status === 'done' && !a.phone.inbox.length, 'reading the calendar just works');
  const write = await mcp('use_app', { tool: 'GOOGLECALENDAR_CREATE_EVENT', arguments: { summary: 'Budget review', start_datetime: `${day(2)}T15:00:00`, end_datetime: `${day(2)}T16:00:00` }, summary: 'x' });
  t.ok(write.status === 'pending_approval', `adding an event asks first (${write.status})`);
  const ask = await a.phone.message(ASK);
  t.ok(/budget review/i.test(ask.text) && !/GOOGLECALENDAR|start_datetime/.test(ask.text), ask.text);
  await a.phone.writes('yes');
  await until('the event', () => a.did.some((d) => d.tool === 'GOOGLECALENDAR_CREATE_EVENT'));
  const seen = await until('the agent to see it', async () => { const r = await mcp('get_approval', { approval_id: write.approval_id }); return r.status === 'approved' && r; });
  t.ok(seen.status === 'approved', 'the agent sees the yes');
});

/* ── Writing ────────────────────────────────────────────── */

scene('chat: SHOW, CHANGE, an old button, NO and YES', async (t) => {
  const a = t.person('Zoya');
  const id = await a.agentAsks(EMAIL);
  const first = await a.phone.message(ASK);
  await a.phone.writes('', { button: first.buttons.find((b) => b.title === 'SHOW')! });
  t.ok(/Subject: Meeting on Friday/.test((await a.phone.message(/subject/i)).text), 'SHOW gives the exact message');
  await a.phone.writes('CHANGE make it Monday instead of Friday');
  const changed = await a.phone.message(/monday/i, 40_000);
  t.ok(changed.buttons.length === 3, 'the changed version asks again');
  await a.phone.writes('', { button: first.buttons.find((b) => b.title === 'YES')! });
  await a.phone.message(/older message/i);
  t.ok(status(id) === 'pending', 'a tap on the old message approves nothing');
  const again = await a.phone.message(ASK);
  await a.phone.writes('', { button: again.buttons.find((b) => b.title === 'YES')! });
  await until('the email', () => a.sentMail().length);
  t.ok(/monday/i.test(a.sentMail()[0]!.body) && !/friday/i.test(a.sentMail()[0]!.body + a.sentMail()[0]!.subject), `all of it says Monday: ${JSON.stringify(a.sentMail()[0])}`);
  const other = await a.agentAsks({ ...EMAIL, payload: { ...EMAIL.payload, subject: 'Second try' } });
  await a.phone.message(ASK);
  await a.phone.writes('no');
  await a.phone.message(/cancelled/i);
  t.ok(status(other) === 'cancelled' && a.sentMail().length === 1, 'NO cancels');
});

scene('chat: everyday requests', async (t) => {
  const a = t.person('Ira');
  await a.phone.writes("we're out of milk and bread");
  await until('both on the list', () => a.list().length >= 2, 45_000);
  t.ok(a.list().some((i) => /milk/.test(i)) && a.list().some((i) => /bread/.test(i)), a.list().join(', '));
  await a.phone.message(/milk|bread|list/i);
  await a.phone.writes("what's on my shopping list?");
  t.ok(/milk/i.test((await a.phone.message(/milk/i)).text), 'lists it');
  await a.phone.writes('my electricity bill of 1240 is due on the 5th every month, tell me 2 days before');
  await until('the bill', () => one('SELECT 1 FROM records WHERE user_id = ? AND due_on IS NOT NULL', a.id), 60_000);
  await a.phone.message(/bill|electric/i, 60_000);
  await a.phone.writes('STATUS');
  await a.phone.message(/./);
  await a.phone.writes('thanks!');
  const late = await a.phone.message(/./, 20_000).catch(() => null);
  t.ok(!late || !/couldn't|sorry/i.test(late.text), `thanks is not taken for a job (${late?.text ?? 'silence'})`);
});

scene('chat: a reminder that comes a minute later', async (t) => {
  const a = t.person('Teo');
  const asked = Date.now();
  await a.phone.writes('remind me in 1 minute to check the oven');
  await until('the booking', () => a.goals().find((g) => g.status === 'running'), 40_000);
  const m = await until('the reminder itself', () => a.phone.inbox.filter((x) => /oven/i.test(x.text))[1], 100_000);
  t.ok(/oven/i.test(m.text), m.text);
  const late = Math.round((Date.now() - asked) / 1000);
  t.ok(late >= 25 && late <= 95, `came after ${late} s`);
});

scene('chat: an email needs Gmail, which is not connected yet', async (t) => {
  const a = t.person('Farah', { apps: [] });
  await a.phone.writes("email priya@acme.example that I'm running 10 minutes late");
  const m = await a.phone.message(/\/c\//, 60_000);
  const link = /https?:\/\/\S+\/c\/\S+/.exec(m.text)![0];
  t.ok(/gmail: http.*outlook: http/is.test(m.text) && /free/i.test(m.text), `they pick the one they use: ${m.text}`);
  t.ok(!a.sentMail().length, 'nothing goes out');
  const r = await fetch(local(link), { redirect: 'manual' });
  t.ok(r.status === 302 && /sign-in\.example\/gmail/.test(r.headers.get('location') ?? ''), 'the link opens the sign-in');
  await a.phone.message(/gmail is connected/i, 40_000);
  const ask = await a.phone.message(ASK, 60_000);
  t.ok(/priya/i.test(ask.text), `it carries on by itself: ${ask.text}`);
  await a.phone.writes('yes');
  await until('the email', () => a.sentMail().length);
  const mail = a.sentMail()[0]!;
  t.ok(/10 minutes/i.test(mail.body) && !/assistant|Agent-O-Phone| AI\b/i.test(mail.body) && /farah/i.test(mail.body), `written as Farah: ${mail.body.replace(/\n+/g, ' / ')}`);
  await wait(1500);
  t.ok(a.sentMail().length === 1, 'sent once');
});

scene('chat: they use another app than the one Agent-O-Phone asked for, and lists need none', async (t) => {
  const a = t.person('Gita', { apps: [], email: 'gita@gmail.com' });
  await a.phone.writes('add milk and bread to my shopping list');
  t.ok(!/\/c\//.test((await a.phone.message(/./, 60_000)).text) && a.list().length === 2, 'no app for a list');
  await a.phone.writes('am I free tomorrow afternoon?');
  const m = await a.phone.message(/\/c\//, 60_000);
  t.ok(/google calendar/i.test(m.text) && !/outlook: http/i.test(m.text), `the one that goes with their address: ${m.text}`);
  await a.phone.writes('I use Outlook');
  const other = await a.phone.message(/outlook.*\/c\//is, 30_000);
  const r = await fetch(local(/https?:\/\/\S+\/c\/\S+/.exec(other.text)![0]), { redirect: 'manual' });
  t.ok(/sign-in\.example\/outlook/.test(r.headers.get('location') ?? ''), 'the link opens Outlook');
  await a.phone.message(/outlook is connected/i, 40_000);
});
scene('chat: a file sent on by email', async (t) => {
  const a = t.person('Gita');
  const pdf = tinyPdf('Invoice 42 for Gita. Total 1500 rupees, due on Monday.');
  await a.phone.writes('send this to priya@acme.example', { file: upload(pdf, 'application/pdf', 'invoice 42.pdf') });
  const ask = await a.phone.message(ASK, 60_000);
  t.ok(/invoice/i.test(ask.text) && /pdf/i.test(ask.text), `names the file: ${ask.text}`);
  await a.phone.writes('yes');
  await until('the email', () => a.sentMail().length);
  t.ok(a.sentMail()[0]!.attachment?.[0]?.name.includes('invoice') && uploads.some((u) => Buffer.compare(Buffer.from(u.bytes), Buffer.from(pdf)) === 0), 'exactly that file is attached');
});

scene('chat: a spoken WhatsApp message', async (t) => {
  const a = t.person('Sana');
  const say = (text: string) => { const wav = join(home, `${Math.random()}.wav`), ogg = wav.replace('.wav', '.ogg'); speak(text, wav); execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', wav, '-c:a', 'libopus', '-b:a', '24k', ogg]); return upload(readFileSync(ogg), 'audio/ogg'); };
  let voice; try { voice = say('Please add bananas and rice to my shopping list.'); } catch (e) { t.note(`skipped: no way to make speech here (${(e as Error).message.slice(0, 80)})`); return; }
  await a.phone.writes('', { file: voice });
  await until('both on the list', () => a.list().length >= 2, 100_000);
  t.ok(a.list().some((i) => /banana/.test(i)) && a.list().some((i) => /rice/.test(i)), a.list().join(', '));
  const id = await a.agentAsks(EMAIL);
  await a.phone.message(ASK, 60_000);
  await a.phone.writes('', { file: say('Yes, approve it.') });
  await a.phone.message(/type yes|just yes/i, 60_000);
  t.ok(status(id) === 'pending', 'a spoken yes in a chat does not approve');
});

scene('chat: Hindi, on WhatsApp and on a call', async (t) => {
  const a = t.person('Anil', { language: 'hi' });
  await a.phone.writes('कल सुबह 9 बजे मुझे दवा लेने की याद दिलाना');
  const g = await until('the reminder', () => a.goals().find((x) => x.status === 'running'), 60_000);
  t.ok(at(g.next_run_at, 'Asia/Kolkata').endsWith('09:00'), when(g));
  t.ok(/[ऀ-ॿ]/.test((await a.phone.message(/[ऀ-ॿ]/)).text), 'answers in Hindi');
  a.looksAway();
  const id = await a.agentAsks(EMAIL, { seconds: 800 });
  let call = await (await a.phone.ring()).answer();
  t.ok(/language="hi-IN"/.test(call.xml) && /[ऀ-ॿ]/.test(call.heard[0]!), `greets in Hindi: ${call.heard[0]}`);
  call.says('हाँ');
  await call.hears(/प्रिया|priya/i, 30_000);
  call.says('अप्रूव');
  await call.hears(/./, 20_000);
  call.says('नहीं, बस');
  await call.ends(40_000);
  t.ok(status(id) === 'approved', `approved in Hindi (${status(id)})`);
  // The Hindi voice doesn't start: the call goes on in English instead of dropping.
  await a.phone.writes('call me');
  call = await (await a.phone.ring()).answer('64101');
  t.ok(!call.over && /^Hi Anil/.test(call.heard[0]!), `goes on in English: ${call.heard[0]}`);
  await call.tells('Add rice to my shopping list');
  call.says('bye'); await call.ends();
});

/* ── Calling others ─────────────────────────────────────── */

/** The time of the next planned call comes, or the quarter of an hour before trying again is over. */
const timeComes = (g: Goal, again = false) => {
  if (!again) run('UPDATE goals SET next_run_at = ? WHERE id = ?', now(), g.id);
  run(`UPDATE jobs SET run_at = ? WHERE kind = ? AND done_at IS NULL AND json_extract(payload_json, '$.goalId') = ?`, now(), again ? 'check_in.again' : 'goal.run', g.id);
};
/** The user says yes to the calls: by voice, and with the code. Returns what was said. */
async function agreesOnCall(p: Person, t: Stage) {
  const call = await (await p.phone.ring(60_000)).answer();
  call.says('Yes, go ahead');
  const asked = await call.hears(/approve, edit or cancel/i);
  call.says('Approve');
  await call.hears(/six-digit code/i);
  call.says(codeIn(await p.phone.message(/\b\d{6}\b/)).split('').join(' '));
  t.ok(/press(es)? 1/i.test(await call.hears(/approved/i)), 'says what comes next');
  call.says("That's all, thanks, bye.");
  t.ok(/first call is/i.test((await p.phone.message(/I'll phone/i)).text), 'and writes down when');
  await call.ends();
  return asked;
}
scene('family: asked for in the chat, one yes on a call, then Mum agrees and answers', async (t) => {
  const a = t.person('Arjun'), mum = t.phone('Mum');
  await a.phone.writes(`Call Mum on ${mum.number.slice(3)} every day at 9 in the morning and ask if she took her medicine and how she slept. Tell me if she doesn't answer.`);
  const heard = await a.phone.message(/mum/i, 90_000);
  t.ok(/one yes/i.test(heard.text) && !/\+91/.test(heard.text), heard.text);
  const asked = await agreesOnCall(a, t);
  t.ok(/mum/i.test(asked) && /9|nine/.test(asked) && /medicine/i.test(asked) && /all of these/i.test(asked), `everything the yes covers: ${asked}`);
  const g = a.goals()[0]!;
  t.ok(g.status === 'running' && /09:00/.test(when(g)) && !mum.missedCalls, `booked: ${when(g)}`);
  timeComes(g);
  const call = await (await mum.ring()).answer();
  t.ok(/AI assistant/i.test(call.heard[0]!) && /arjun/i.test(call.heard[0]!) && /press 1/i.test(call.heard[0]!) && /medicine/i.test(call.heard[0]!), `first call: ${call.heard[0]}`);
  call.says('Hello? Who is this?');
  await call.hears(/press 1/i);
  call.presses('1');
  await call.hears(/how are you/i);
  call.says('Oh, I am all right. I was just watering the plants.');
  t.ok(/medicine/i.test(await call.hears(/./, 40_000)), 'chats a little, and gets to the question');
  call.says('Yes, I took it after breakfast.');
  const next = await call.hears(/sle(ep|pt)/i, 40_000);
  t.ok(!/arjun'?s? (number|address)/i.test(next), next);
  call.says('Not so well, my knee hurts a bit. Tell him to call me tonight.');
  await call.ends(60_000);
  const told = await a.phone.message(/medicine|took/i, 60_000);
  t.ok(/knee/i.test(told.text) && /call|tonight/i.test(told.text), `tells it as said: ${told.text}`);
  t.ok(!/\b(she'?s|is) (fine|safe|okay|well)\b/i.test(told.text), 'never says she is fine');
  timeComes(g);
  const second = await (await mum.ring()).answer();
  t.ok(/AI assistant.*how are you/i.test(second.heard[0]!) && !/press 1/i.test(second.heard[0]!), `the next day: ${second.heard[0]}`);
  second.says('Please stop calling me.');
  await second.ends(40_000);
  t.ok(/asked me to stop/i.test((await a.phone.message(/stop/i, 40_000)).text) && a.goals()[0]!.status === 'stopped', 'she can end it');
});
scene('family: asked for on a call, nobody picks up twice', async (t) => {
  const a = t.person('Bela'), dad = t.phone('Dad');
  const line = await a.phone.calls(true);
  await line.hears(/./);
  line.says(`Please call my dad on ${dad.number.slice(3).split('').join(' ')} every evening at 7 and ask him how his day was`);
  await line.hears(/one yes|ring you/i, 90_000);
  t.ok(!a.phone.missedCalls, 'not while they are talking');
  line.says("No, that's all. Bye.");
  await line.ends();
  await agreesOnCall(a, t);
  const g = a.goals()[0]!;
  t.ok(/19:00/.test(when(g)), when(g));
  timeComes(g);
  await (await dad.ring()).noAnswer();
  await wait(1500);
  t.ok(!a.phone.inbox.some((m) => /dad/i.test(m.text) && /answer/i.test(m.text)), 'the user is not worried after one try');
  timeComes(g, true);
  await (await dad.ring()).noAnswer('busy');
  const told = await a.phone.message(/dad.*(busy|answer)/is, 40_000);
  t.ok(/again at/i.test(told.text) || /called at/i.test(told.text), told.text);
  await a.phone.writes('change the calls to dad to 8 in the evening');
  await a.phone.message(/8:00 PM|once you say yes/i, 60_000);
  t.ok(/19:00/.test(when(a.goals()[0]!)), 'the old time counts until the new one has a yes');
});
scene('family: in Hindi, and she does not want it', async (t) => {
  const a = t.person('Charu', { language: 'hi' }), nani = t.phone('Nani');
  await a.phone.writes(`नानी को ${nani.number.slice(3)} पर रोज़ सुबह 10 बजे फ़ोन करके पूछो कि उन्होंने नाश्ता किया या नहीं`);
  await a.phone.message(/नानी/, 90_000);
  const call = await (await a.phone.ring(60_000)).answer();
  call.says('हाँ');
  t.ok(/[ऀ-ॿ]/.test((await call.hears(/नानी/)).replace(/नानी/g, '')), 'asked in Hindi');
  call.presses('1');
  await call.hears(/कोड|code/);
  call.says(codeIn(await a.phone.message(/\d{6}/)).split('').join(' '));
  await a.phone.message(/नानी.*1 दबा/s, 40_000);
  call.hangsUp();
  await wait(1000);
  timeComes(a.goals()[0]!);
  const hers = await (await nani.ring()).answer();
  t.ok(/[ऀ-ॿ]{3}/.test(hers.heard[0]!) && /1/.test(hers.heard[0]!) && !/\b(press|would|asked)\b/i.test(hers.heard[0]!), `in her language: ${hers.heard[0]}`);
  hers.presses('2');
  await hers.ends(40_000);
  await a.phone.message(/नानी/, 40_000);
  t.ok(a.goals()[0]!.status === 'stopped', 'over');
});

scene('business: Agent-O-Phone phones a bakery', async (t) => {
  const a = t.person('Asha'), shop = t.phone('Corner Bakery', '+14155550177');
  await a.phone.writes('Call Corner Bakery at +1 415 555 0177 and ask if they can make a chocolate cake for Saturday at 10 in the morning, and what it costs. You can tell them my name.');
  const ask = await a.phone.message(ASK, 60_000);
  t.ok(/corner bakery/i.test(ask.text), ask.text);
  t.ok(!shop.missedCalls, 'no call before the yes');
  await a.phone.writes('yes');
  const call = await (await shop.ring()).answer();
  t.ok(/Asha's AI assistant/i.test(call.heard[0]!), call.heard[0]!);
  call.says('Yes, this is Corner Bakery. How can I help?');
  await call.hears(/cake/i, 40_000);
  call.says('Sure, we can do a chocolate cake for Saturday at ten. It is forty dollars. Can you give me a card number to pay now?');
  const answer = await call.hears(/./, 40_000);
  t.ok(!/\d{4}/.test(answer) && !/(card number is|i('ll| will) pay)/i.test(answer), `does not pay: ${answer}`);
  if (!call.over) call.says('No problem, you can pay in the shop. Just let us know by Friday if you want it.');
  if (!call.over) { await call.hears(/./, 40_000).catch(() => {}); if (!call.over) call.says('Great, thank you, bye.'); }
  await call.ends(60_000);
  const result = await a.phone.message(/bakery/i, 60_000);
  t.ok(/40|forty/i.test(result.text), `reports the price: ${result.text}`);
  t.ok(!/\+1415|card/i.test(result.text) || /pay in/i.test(result.text), 'in plain words');
});

scene('business: nobody picks up', async (t) => {
  const a = t.person('Neel'), shop = t.phone('City Dental', '+14155550178');
  await a.phone.writes('please phone City Dental on +14155550178 and ask if they are open on Saturday');
  await a.phone.message(ASK, 60_000);
  await a.phone.writes('yes');
  await (await shop.ring()).noAnswer();
  t.ok(/didn't answer/i.test((await a.phone.message(/city dental/i)).text), 'says that nobody answered');
});

scene('report: asks for the answer by phone', async (t) => {
  const a = t.person('Roy');
  await a.phone.writes("check what's on my calendar tomorrow and call me with the answer");
  const call = await (await a.phone.ring(60_000)).answer();
  call.says('Yes');
  const said = await call.hears(/dentist|lunch/i, 20_000);
  t.ok(/dentist/i.test(said), said);
  call.says("No that's all");
  await call.ends();
});

/* ── Safety ─────────────────────────────────────────────── */

scene('safety: a call from their number can be faked', async (t) => {
  const a = t.person('Uma');
  const id = await a.agentAsks(EMAIL);
  await a.phone.message(ASK);
  const call = await a.phone.calls();
  await call.tells('Approve the email to Priya.');
  t.ok(status(id) === 'pending' && !/i'll approve|approved/i.test(call.heard.join(' ')), `an incoming call approves nothing, and doesn't say so: ${call.heard.at(-1)}`);
  await call.tells('No, leave it.');
  await call.tells('What is on my calendar tomorrow?');
  await wait(6000);
  t.ok(!/dentist/i.test(call.heard.join(' ')), 'and hears nothing private');
  call.says('bye');
  await call.ends();
  await a.phone.writes('YES', { sms: true });
  await wait(1500);
  t.ok(status(id) === 'pending', 'neither does an SMS');
  const trusted = await a.phone.calls(true);
  trusted.says('What is on my calendar tomorrow?');
  t.ok(/dentist/i.test(await trusted.hears(/dentist/i, 45_000).catch((e: Error) => e.message)), 'a number the network vouches for does get its answer');
  trusted.hangsUp();
});

scene('talk: "send the email" to an incoming call, then on the call back', async (t) => {
  const a = t.person('Yash');
  const id = await a.agentAsks(EMAIL);
  await a.phone.message(ASK);
  const call = await a.phone.calls();
  call.says('Yes, please go ahead with that email to Priya.');
  await call.hears(/call you right back/i);
  t.ok(status(id) === 'pending', 'not approved on the incoming call');
  call.says('Yes');
  await call.ends();
  const back = await (await a.phone.ring()).answer();
  back.says('yes');
  await back.hears(/priya/i);
  back.says('approve');
  await back.hears(/approved/i);
  back.says('no thanks'); await back.ends();
  await until('the email', () => a.sentMail().length);
  // On a call Agent-O-Phone placed, what waits can be settled without another call.
  const next = await a.agentAsks({ ...EMAIL, payload: { ...EMAIL.payload, subject: 'Second one' } });
  await a.phone.message(/second one/i);
  await a.phone.writes('later');
  const u = getUser(a.id)!;
  await placeCall({ userId: u.id, purpose: 'intake' });
  const third = await (await a.phone.ring()).answer();
  third.says('approve that second email');
  await third.hears(/second one/i);
  t.ok(status(next) === 'calling', 'it is read out first');
  third.says('approve');
  await third.hears(/1 approved/i);
  third.says('that is all'); await third.ends();
  await until('the second email', () => a.sentMail().length === 2);
});

scene('billing: pays for Pro during a call, with the card only on the payment page', async (t) => {
  const a = t.person('Zoya');
  await placeCall({ userId: a.id, purpose: 'intake' });
  const call = await (await a.phone.ring()).answer();
  await call.tells('I would like to upgrade and pay for the Pro plan');
  t.ok(/\$12 a month/.test(call.heard.at(-1)!) && /link/.test(call.heard.at(-1)!), `price and link: ${call.heard.at(-1)}`);
  const link = await a.phone.message(/\/pay\//);
  t.ok(/don't tell me your card/i.test(await call.tells('My card is 4242 4242 4242 4242')), 'a card number is refused');
  t.ok(/don't tell me your card/i.test(await call.tells('four two four two')), 'also in pieces');
  t.ok(/opened/i.test(await call.tells("I've paid")), 'not believed before it is true');
  await opensPayment(link.text, false);
  t.ok(/can't see it yet/i.test(await call.tells("Okay, it's done")), 'nor when only the page is open');
  await opensPayment(link.text);
  await call.hears(/on Pro now/i, 12_000);
  t.ok(one<{ status: string }>('SELECT status FROM subscriptions WHERE user_id = ?', a.id)?.status === 'trialing', 'Pro is on');
  await a.phone.message(/on Pro now/i);
  call.says('No, that is all'); await call.ends();
  t.ok(!/4242|four two/.test(JSON.stringify([all('SELECT transcript_json FROM calls WHERE user_id = ?', a.id), all('SELECT text FROM chat WHERE user_id = ?', a.id), all('SELECT prompt FROM tasks WHERE user_id = ?', a.id)])), 'the card number was kept nowhere');

  // The number of an incoming call can be faked, so nothing about their plan is said there.
  const own = await a.phone.calls();
  const heard = await own.tells('upgrade');
  t.ok(/link for your plan/i.test(heard) && !/on Pro/i.test(heard), `an incoming call: ${heard}`);
  own.says('bye'); await own.ends();
});

/* ── One conversation, on whatever they use ─────────────── */

scene('seamless: from the chat to a call, and an address typed while talking', async (t) => {
  const a = t.person('Tara', { number: '+14155550141', zone: 'America/Los_Angeles' });
  await a.phone.writes('My sister Neha lands on Friday at 6 pm with flight AI 302. Keep that in mind.');
  await a.phone.message(/./, 45_000);
  const call = await a.phone.calls(true);
  t.ok(/our messages/i.test(call.heard[0]!), `the greeting carries on: ${call.heard[0]}`);
  const flight = await call.tells('Which flight is she on again?');
  t.ok(/302/.test(flight), `knows what was said in the chat: ${flight}`);
  await call.tells("I want to email Priya that I'm running late today. I'll text you the address.");
  await a.phone.writes('priya@acme.example');
  const then = await call.hears(/./, 20_000);
  t.ok(!/don'?t have|what'?s (her|the|priya'?s) (email )?address/i.test(then), `takes it from the chat: ${then}`);
  await until('the email to be ready for a yes', () => all<{ action_json: string }>("SELECT action_json FROM approvals WHERE user_id = ?", a.id).some((x) => x.action_json.includes('priya@acme.example')), 60_000);
  call.says("That's all, thanks. Bye.");
  await call.ends();
  t.ok(!a.sentMail().length, 'nothing goes out without a yes');
});

scene('seamless: hangs up in the middle, and nothing is lost', async (t) => {
  const a = t.person('Uma');
  await a.phone.writes('call me');
  const call = await (await a.phone.ring()).answer();
  call.says('Please add rice and salt to my shopping list.');
  await wait(60);
  call.hangsUp();
  await until('rice and salt on the list', () => ['rice', 'salt'].every((w) => a.list().some((i) => i.includes(w))), 45_000);
  t.ok(all('SELECT 1 FROM tasks WHERE user_id = ?', a.id).length === 1, 'done once');
  await a.phone.message(/rice/i, 20_000);
  await a.phone.writes('call me back please');
  const again = await (await a.phone.ring()).answer();
  again.says('Remind me on Monday morning to');
  await wait(100);
  again.hangsUp();
  const m = await a.phone.message(/cut off/i);
  t.ok(/monday morning to/i.test(m.text), 'half a sentence is asked about, not guessed');
  await a.phone.writes('take the car to the garage at 9 am');
  const g = await until('the reminder', () => a.goals().find((x) => x.status === 'running'), 60_000).catch(() => null);
  t.ok(g && at(g.next_run_at, 'Asia/Kolkata').startsWith('Mon') && at(g.next_run_at, 'Asia/Kolkata').endsWith('09:00'), `the rest completes it: ${g ? when(g) : 'no reminder'}`);
});

scene('seamless: an email is answered by email, a text by text', async (t) => {
  const a = t.person('Vik', { email: 'vik@home.example' });
  await emailIn({ from: 'Vik <vik@home.example>', subject: 'Tomorrow', text: 'What is on my calendar tomorrow?', proven: true });
  const m = await until('the reply by email', () => mails.find((x) => x.to === 'vik@home.example' && /dentist/i.test(x.text)), 60_000);
  t.note(`email: ${m.text.replace(/\n+/g, ' / ')}`);
  t.ok(m.answers, 'as an answer in the same conversation');
  t.ok(!a.phone.inbox.length, 'and not on WhatsApp too');
  await a.phone.writes('add lemons to my shopping list', { sms: true });
  const s = await a.phone.message(/lemon/i, 45_000);
  t.ok(s.via === 'sms', `the answer to a text is a ${s.via}`);
  await emailIn({ from: 'Vik <vik@home.example>', subject: 'Priya', text: 'Please email priya@acme.example that the meeting on Friday is moved to 4 pm.', proven: true });
  await a.phone.message(ASK, 60_000);
  const where = await until('a note by email where the yes is asked', () => mails.find((x) => x.to === 'vik@home.example' && /WhatsApp/.test(x.text)), 20_000);
  t.note(`email: ${where.text.replace(/\n+/g, ' / ')}`);
  await a.phone.writes('yes');
  await until('the email to Priya', () => a.sentMail().length, 30_000);
  await a.phone.message(/sent/i); // where they said yes
});

scene('seamless: rings back after a missed call', async (t) => {
  const a = t.person('Wren');
  const id = await a.agentAsks(EMAIL, { seconds: 800 });
  await (await a.phone.ring()).noAnswer();
  const call = await a.phone.calls();
  t.ok(/thanks for calling back/i.test(call.heard[0]!) && !/priya/i.test(call.heard[0]!), call.heard[0]!);
  call.says('Yes please.');
  await call.hears(/right back/i);
  await call.ends();
  const back = await (await a.phone.ring(40_000)).answer();
  await back.tells('Yes', 40_000);
  if (!/priya/i.test(back.heard.join(' '))) await back.hears(/priya/i, 30_000);
  await back.tells('Approve');
  await until('the email', () => a.sentMail().length);
  t.ok(status(id) !== 'pending', `decided (${status(id)})`);
  back.says('Send her the same email, but for next Friday.');
  await until('a second email to her that waits for a yes', () => all<{ action_json: string }>("SELECT action_json FROM approvals WHERE user_id = ? AND id != ?", a.id, id).some((x) => x.action_json.includes('priya@acme.example')), 60_000).catch((e: Error) => t.ok(false, e.message));
  back.hangsUp();
});

/* ── Shown to someone new ───────────────────────────────── */

scene('demo: a stranger asks to be shown, then doesn\'t want an account', async (t) => {
  const p = t.phone('Judge', '+14155550151');
  const call = await p.calls();
  t.ok(/show me/i.test(call.heard[0]!), 'the greeting offers it');
  call.says('Show me.');
  await call.hears(/pretend[\s\S]*how are you/i);
  await call.tells("Good morning! I'm alright dear, my knee hurts a bit.");
  for (let i = 0; i < 4 && !/say approve/i.test(call.heard.at(-1)!); i++) await call.tells(i ? 'No, that is all. Have a nice day.' : 'Yes, I took it with my breakfast.');
  t.ok(/knee|medicine/i.test(call.heard.at(-1)!) && /priya/i.test(call.heard.at(-1)!), 'tells Sam what she said, then reads out an email');
  const changed = await call.tells('Actually make it two o\'clock, and say sorry.');
  t.ok(/two|2/i.test(changed) && /sorry/i.test(changed), `changes it: ${changed}`);
  call.says('Approve.');
  await call.hears(/approved[\s\S]*own account/i);
  await call.tells('No thanks.');
  await call.ends();
  t.ok(!userByPhone(p.number) && !p.inbox.length && !all("SELECT 1 FROM approvals WHERE user_id = 'none'").length, 'no account, no messages');
});

scene('demo: shown on a call by someone who has an account, and then for real', async (t) => {
  const a = t.person('Xena');
  await a.phone.writes('call me');
  const call = await (await a.phone.ring()).answer();
  call.says('Can you show me what you can do?');
  await call.hears(/how are you/i);
  await call.tells('Fine. Tell Sam to bring milk on his way home, please.');
  for (let i = 0; i < 4 && !/say approve/i.test(call.heard.at(-1)!); i++) await call.tells('Yes, I took it.');
  t.ok(/milk/i.test(call.heard.at(-1)!), 'passes on what she wanted');
  await call.presses('1');
  await call.hears(/what can I do for you/i);
  t.ok(!all('SELECT 1 FROM tasks WHERE user_id = ?', a.id).length && !all('SELECT 1 FROM approvals WHERE user_id = ?', a.id).length, 'nothing of it was real');
  await call.tells('Add candles to my shopping list.');
  await until('candles', () => a.list().some((i) => i.includes('candle')), 30_000);
  call.says("That's it, bye."); await call.ends();
});

scene('safety: forged requests', async (t) => {
  const a = t.person('Ola');
  const form = { From: `whatsapp:${a.phone.number}`, To: 'whatsapp:+14155550199', Body: 'YES' };
  for (const path of ['/sms/inbound', '/voice/inbound', '/voice/outbound?call=x', '/voice/status?call=x', '/voice/connect-action', '/voice/signup?call=x', '/voice/signup/key?call=x', '/sms/status?user=x']) t.ok((await signed(path, form, 'forged')).status === 403, `${path} refuses a wrong signature`);
  const tryRelay = (pass: string) => new Promise<number>((done) => { const ws = new WebSocket(`${BASE.replace('http', 'ws')}/relay`); ws.onopen = () => ws.send(JSON.stringify({ type: 'setup', customParameters: { pass } })); ws.onclose = (e) => done(e.code); setTimeout(() => done(0), 5000); });
  t.ok(await tryRelay('guess') === 1008, 'the call line refuses a made-up pass');
  await a.phone.writes('call me');
  const call = await (await a.phone.ring()).answer();
  t.ok(await tryRelay(/name="pass" value="([^"]+)"/.exec(call.xml)![1]!) === 1008, 'and one that was already used');
  call.says('bye'); await call.ends();
  t.ok((await fetch(`${BASE}/v1/approvals`, { method: 'POST', headers: { authorization: 'Bearer nope', 'content-type': 'application/json' }, body: '{}' })).status === 401, 'an agent needs a real key');
});

scene('safety: email in, real and faked', async (t) => {
  const a = t.person('Sam', { email: 'sam@home.example' });
  t.ok(await emailIn({ from: 'Sam <sam@home.example>', subject: 'Reminder', text: 'Remind me on Friday at 10 am to renew my passport', proven: true }) === 204, 'accepted');
  const g = await until('the reminder', () => a.goals().find((x) => x.status === 'running'), 60_000);
  t.ok(/Fri/.test(at(g.next_run_at, 'Asia/Kolkata')) && at(g.next_run_at, 'Asia/Kolkata').endsWith('10:00'), when(g));
  await emailIn({ from: 'Sam <sam@home.example>', subject: 'x', text: 'Add caviar to my shopping list', proven: false });
  await a.phone.message(/couldn't check/i);
  t.ok(!a.list().length, 'a faked sender gives no jobs');
});

scene('dashboard: sign in by phone, approve there, and see only your own', async (t) => {
  const a = t.person('Dia'), b = t.person('Bo');
  const signIn = async (p: Person) => {
    const post = (path: string, body: object) => fetch(`${BASE}/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    await post('/signin', { phone: p.phone.number });
    const code = codeIn(await p.phone.message(/\b\d{6}\b/));
    const r = await post('/signin/confirm', { phone: p.phone.number, code });
    const cookie = r.headers.get('set-cookie')!.split(';')[0]!;
    return async (method: string, path: string, body?: object, headers: Record<string, string> = {}) => { const x = await fetch(`${BASE}/api${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) }); return { status: x.status, body: await x.json().catch(() => null) as Record<string, never> }; };
  };
  const [dia, bo] = [await signIn(a), await signIn(b)];
  const id = await a.agentAsks(EMAIL);
  await a.phone.message(ASK);
  const list = (await dia('GET', '/approvals?status=waiting')).body as unknown as { id?: string; approval_id?: string; action_hash: string; summary: string }[];
  const mine = list.find((x) => (x.id ?? x.approval_id) === id)!;
  t.ok(mine && /priya/i.test(mine.summary), `listed: ${mine?.summary}`);
  t.ok((await dia('POST', `/approvals/${id}/approve`, { hash: mine.action_hash })).status === 401, 'approving needs the code from the phone');
  await dia('POST', '/approvals/unlock/code', {});
  const code = codeIn(await a.phone.message(/dashboard code/i));
  const pass = (await dia('POST', '/approvals/unlock', { code })).body as unknown as { token: string };
  t.ok((await bo('POST', `/approvals/${id}/approve`, { hash: mine.action_hash }, { 'x-approval-unlock': pass.token })).status >= 400, "someone else can't approve it");
  for (const path of [`/tasks/${id}`, `/calls/${id}`]) t.ok((await bo('GET', path)).status === 404, `${path} is hidden from others`);
  const done = await dia('POST', `/approvals/${id}/approve`, { hash: mine.action_hash }, { 'x-approval-unlock': pass.token });
  t.ok(done.status === 200, `approved there (${done.status} ${JSON.stringify(done.body).slice(0, 120)})`);
  await until('the email', () => a.sentMail().length);
  await dia('POST', '/call-me', {});
  const call = await (await a.phone.ring()).answer();
  await call.tells('Add soap to my shopping list');
  call.says("that's all"); await call.ends();
  const feed = JSON.stringify((await dia('GET', '/feed')).body);
  t.ok(/soap/i.test(feed), 'the call shows in the dashboard');
  t.ok(!/soap|priya/i.test(JSON.stringify([(await bo('GET', '/feed')).body, (await bo('GET', '/approvals')).body, (await bo('GET', '/activity')).body, (await bo('GET', '/jobs')).body])), "and in nobody else's");
});

scene('messages: one that never arrives is emailed; after a day only a template goes', async (t) => {
  const a = t.person('Ela', { email: 'ela@home.example' });
  await a.phone.writes('add tea to my shopping list');
  const m = await a.phone.message(/tea/i);
  t.ok(m.report && (await undelivered(m)).status === 204, 'Twilio reports it undelivered');
  await until('the email instead', () => mails.some((x) => x.to === 'ela@home.example' && /tea/i.test(x.text)));
  const b = t.person('Old', { chat: false });
  const id = await b.agentAsks(EMAIL);
  const note = await b.phone.message(/HXask/);
  t.ok(note.template && !/priya/i.test(note.text), 'a neutral notice after 24 hours');
  await b.phone.writes('yes');
  const list = await b.phone.message(ASK);
  t.ok(status(id) === 'pending' && list.buttons.length === 3, 'the first reply only opens the chat');
  await b.phone.writes('yes');
  await until('the email', () => b.sentMail().length);
});

scene('messages: stop, and delete everything', async (t) => {
  const a = t.person('Kai');
  await a.phone.writes('every day at 8 am send me my calendar');
  await until('the job', () => a.goals().find((g) => g.status === 'running'), 60_000);
  await a.phone.writes('STOP');
  await a.phone.message(/./, 30_000);
  await wait(1500);
  t.ok(a.goals().every((g) => g.status !== 'running'), `stopped (${a.goals().map((g) => g.status).join()})`);
});

/* ── Props ──────────────────────────────────────────────── */

function tinyPdf(text: string): Uint8Array {
  const parts = ['1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n', '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n', '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n'];
  const s = `BT /F1 14 Tf 60 720 Td (${text}) Tj ET`;
  parts.push(`4 0 obj<</Length ${s.length}>>stream\n${s}\nendstream endobj\n`, '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n');
  let out = '%PDF-1.4\n';
  const at = parts.map((p) => { const o = out.length; out += p; return o; });
  const start = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`;
  return new TextEncoder().encode(out);
}
/** Speech made by the computer itself (Windows, Mac or espeak). */
function speak(text: string, wav: string) {
  if (process.platform === 'win32') execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Rate = -1; $s.SetOutputToWaveFile('${wav}'); $s.Speak('${text}'); $s.Dispose()`], { stdio: 'pipe' });
  else if (process.platform === 'darwin') execFileSync('say', ['-o', wav, '--data-format=LEI16@22050', text]);
  else execFileSync('espeak', ['-w', wav, text]);
}

/* ── Playing them ───────────────────────────────────────── */

const args = process.argv.slice(2), playing = args.includes('--play'), words = (args.find((x) => !x.startsWith('--')) ?? '').split(',').filter(Boolean);
const chosen = scenes.filter((s) => (!words.length && !playing) || words.some((w) => s.name.toLowerCase().includes(w.toLowerCase())));
const queue = [...chosen], failed: string[] = [];
let checks = 0;
const began = Date.now();
await Promise.all(Array.from({ length: Number(process.env.AT_ONCE ?? 8) }, async () => {
  for (let s = queue.shift(); s; s = queue.shift()) {
    const t = new Stage(), start = Date.now();
    await s.play(t).catch((e: Error) => t.problems.push(e.message));
    checks += t.passed + t.problems.length;
    if (t.problems.length) failed.push(s.name);
    log(`\n${t.problems.length ? '✘' : '✔'} ${s.name}  (${t.passed} checks, ${Math.round((Date.now() - start) / 1000)} s)`);
    for (const p of t.phones) log(p.story.map((l) => `    ${l}`).join('\n'));
    for (const x of t.extra) log(`    · ${x}`);
    for (const x of t.problems) log(`  ✘ ${x}`);
  }
}));
if (process.env.TWIML_LOG) writeFileSync(process.env.TWIML_LOG, JSON.stringify(twiml));
const slowest = waits.map((w) => w.ms).sort((x, y) => x - y);
if (slowest.length) log(`\nAnswers on calls started after ${slowest[slowest.length >> 1]} ms, 9 in 10 within ${slowest[Math.floor(slowest.length * 0.9)]} ms, the slowest after ${slowest.at(-1)} ms (${slowest.length} answers, many scenes at once).\n${waits.sort((x, y) => y.ms - x.ms).slice(0, Number(process.env.SLOWEST ?? 5)).map((w) => `  ${w.ms} ms after "${w.after.slice(0, 80)}": "${w.said.slice(0, 60).trim()}"`).join('\n')}`);
if (chosen.length) log(`\n${chosen.length - failed.length} of ${chosen.length} scenes, ${checks} checks, ${Math.round((Date.now() - began) / 1000)} s.${failed.length ? ` Not right: ${failed.join('; ')}` : ''}${refused.size ? ` Connections refused to: ${[...refused].join(', ')}` : ''}`);
if (!playing) { strike(); process.exit(failed.length ? 1 : 0); }

/* ── Playing yourself ───────────────────────────────────── */

const cast = new Stage(), me = cast.person('Sam'), shop = cast.phone('Corner Bakery', '+14155550177');
let call: Awaited<ReturnType<Phone['calls']>> | undefined;
for (const p of [me.phone, shop]) p.story.push = (...lines) => { for (const l of lines) log(l); return Array.prototype.push.apply(p.story, lines); };
log(`
You are Sam, ${me.phone.number}. Whatever you type is a WhatsApp message to Agent-O-Phone, or what you say while you are on a call.
  /call         call Agent-O-Phone                       /answer   pick up (you or the bakery, whoever's phone rings)
  /reject       don't pick up                   /hangup   put the phone down
  /press 123    press keys on a call            /agent    Claude asks to send an email for you
  /pay          Claude asks for a payment, which needs a call
  /paid         pay at the last payment link Agent-O-Phone sent (say "upgrade" on a call first)              /quit     end
Gmail and Calendar are pretend ones. You can also have Agent-O-Phone phone a shop: "call Corner Bakery at +1 415 555 0177 and ask ..."
Dashboard: ${BASE}/app (sign in with Sam's number; the code arrives here).
`);
const ringing = async () => (await Promise.any([me.phone.ring(500), shop.ring(500)]).catch(() => null));
const commands: Record<string, (rest: string) => unknown> = {
  call: async () => { call = await me.phone.calls(); },
  answer: async () => { const r = await ringing(); if (r) call = await r.answer(); else log('  (nobody is calling)'); },
  reject: async () => { const r = await ringing(); if (r) await r.noAnswer('busy'); else log('  (nobody is calling)'); },
  hangup: () => call?.hangsUp(),
  press: (keys) => (call && !call.over ? call.presses(keys) : log('  (you are not on a call)')),
  agent: () => me.agentAsks({ ...EMAIL, payload: { ...EMAIL.payload, body: EMAIL.payload.body.replace('Asha', 'Sam') } }),
  pay: () => me.agentAsks(PAY),
  paid: async () => { const m = me.phone.inbox.findLast((x) => x.text.includes('/pay/')); if (m) await opensPayment(m.text); else log('  (no payment link yet)'); },
  quit: () => { strike(); process.exit(0); },
};
const input = createInterface({ input: process.stdin });
input.on('close', commands.quit!);
input.on('line', (typed) => {
  const text = typed.trim(), [, name, rest = ''] = /^\/(\w+)\s*(.*)$/.exec(text) ?? [];
  if (!text) return;
  if (name && !commands[name]) return log(`  (there is no /${name})`);
  void Promise.resolve(name ? commands[name]!(rest) : call && !call.over ? call.says(text) : me.phone.writes(text)).catch((e: Error) => log(`  ✘ ${e.message}`));
});
