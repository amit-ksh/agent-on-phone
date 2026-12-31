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
const { readAloud } = await import('../src/voice/speech.ts');
const { explain, oneLine, plainError, resultLine, spokenSummary } = await import('../src/orchestrator/summary.ts');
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
  assert.match(heard, /sam@acme\.example with the subject "Our plan"\. It says: "Please cancel my trial today"\. Say approve/);
  assert.ok(!c.sent.join(' ').includes('harmless'));
});

test('a long email is summarised by Agent-O-Phone, and "read it" reads all of it', async () => {
  gist = async () => '{"text": "It says the plan no longer fits and asks for a smaller one."}';
  const c = await callAbout(longBody);
  const heard = await c.say('Yes');
  assert.match(heard, /In short, it says the plan no longer fits and asks for a smaller one\. Say "read it" for the full message/);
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
  ready('{"text": "it asks for a smaller plan"}');
  await new Promise((r) => setTimeout(r, 40));
  assert.match(c.sent.at(-1)!, /it asks for a smaller plan/);
});

test('if no summary can be made, Agent-O-Phone reads how the message starts', async () => {
  gist = async () => { throw new Error('model down'); };
  assert.match(await spokenSummary({ tier: 'medium' }, email(`${longBody} Again.`)), /It starts: "Point 1 explains/);
});

test('people in copy and the contents of custom actions are spoken', async () => {
  const cc = { type: 'send_email' as const, payload: { ...email('Hi').payload, cc: ['boss@acme.example'] } };
  assert.match(await spokenSummary({ tier: 'medium' }, cc), /copying boss@acme\.example/);
  gist = async () => '{"text": "Delete the customers table"}';
  assert.match(await spokenSummary({ tier: 'high' }, { type: 'delete_data', payload: { name: 'customers table' } }), /I'd like to delete the customers table\. This is high risk/);
});

const sheet = { type: 'tool_call' as const, payload: { toolkit: 'googlesheets', tool: 'GOOGLESHEETS_UPSERT_ROWS', arguments: { spreadsheetId: '1M55ndoy1TAU4AlG4iZAeXFXuVf6yRIHeTgYouNFJXfA', sheetName: 'Sheet1', keyColumn: 'Company', headers: ['Company', 'Role', 'Apply Link'], rows: [['Hawk', 'Frontend Engineer', 'https://jobs.example/1'], ['Omnea', 'Lead', 'https://jobs.example/2']] } } };
const RAW = /spreadsheetId|1M55|keyColumn|headers|https?:|UPSERT|Sheet1|[{}[\]]/;

test('an action with lots of data is described in one plain sentence, on calls and in messages', async () => {
  gist = async () => '{"text": "Add 2 jobs to your job tracker, Hawk and Omnea"}';
  assert.equal(await oneLine(sheet), 'Add 2 jobs to your job tracker, Hawk and Omnea, in Google Sheets');
  assert.match(await spokenSummary({ tier: 'medium' }, sheet), /^I'd like to add 2 jobs to your job tracker, Hawk and Omnea, in Google Sheets\. Say approve/);
});

test('raw fields never get through, even if the model returns them or is down', async () => {
  const fresh = () => ({ ...sheet, payload: { ...sheet.payload, arguments: { ...sheet.payload.arguments, n: Math.random() } } });
  for (const answer of ['headers: [Company, Role]', 'Update 1M55ndoy1TAU4AlG4iZAeXFXuVf6yRIHeTgYouNFJXfA', 'Open https://jobs.example/1', 'Run GOOGLESHEETS_UPSERT_ROWS']) {
    gist = async () => JSON.stringify({ text: answer });
    for (const said of [await oneLine(fresh()), await explain(fresh()), await spokenSummary({ tier: 'medium' }, fresh())]) assert.doesNotMatch(said, RAW, said);
  }
  gist = async () => { throw new Error('down'); };
  for (const said of [await oneLine(fresh()), await explain(fresh())]) { assert.doesNotMatch(said, RAW); assert.match(said, /Google Sheets/); }
});

test('results are one short line in the past tense and never repeat the message', async () => {
  const mail = { type: 'send_email' as const, payload: { ...email('Can we meet on Friday?').payload, to: ['sam@acme.example'], subject: 'Friday' } };
  assert.equal(await resultLine(mail), 'Email sent to sam@acme.example.');
  assert.equal(await resultLine(mail, 'Gmail needs to be connected again'), 'Couldn\'t send your email to sam@acme.example about "Friday": Gmail needs to be connected again.');
  const event = { type: 'tool_call' as const, payload: { toolkit: 'googlecalendar', tool: 'GOOGLECALENDAR_CREATE_EVENT', arguments: { summary: 'Plan and add ideas', start_datetime: 'Friday 3 pm', attendees: ['Sam'] } } };
  assert.equal(await resultLine(event), 'Added "Plan and add ideas" to your Google Calendar at Friday 3 pm and invited Sam.');
  const on = (start_datetime: string) => resultLine({ type: 'tool_call', payload: { toolkit: 'googlecalendar', tool: 'GOOGLECALENDAR_CREATE_EVENT', arguments: { summary: 'Budget', start_datetime } } });
  assert.equal(await on('2026-12-28T15:00:00'), 'Added "Budget" to your Google Calendar on Mon 28 Dec 2026 at 3:00 PM.');
  assert.equal(await on('2026-12-28T15:00:00+05:30'), 'Added "Budget" to your Google Calendar on Mon 28 Dec 2026 at 3:00 PM.');
  assert.equal(await on('2026-12-28T09:30:00Z'), 'Added "Budget" to your Google Calendar on Mon 28 Dec 2026 at 9:30 AM UTC.');
  assert.equal(await resultLine(sheet), 'Added 2 jobs to your job tracker, Hawk and Omnea, in Google Sheets.');
});

test('failures are explained without codes', () => {
  assert.equal(plainError('Failed to write sheet headers: The caller does not have permission', 'Google Sheets'), "your Google Sheets account isn't allowed to change that");
  assert.equal(plainError(new Error('HTTP 500 {"x":1}'), 'Notion'), "Notion didn't answer");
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
  const use = { body: async () => 'Agent-O-Phone code: 123456', email: async (_u: string, _s: string, text: string) => { emails.push(text); return true; } };
  assert.equal(await messageFailed(OWNER_ID, 'SM1', { ...use, email: async () => false }), false);
  assert.equal(await messageFailed(OWNER_ID, 'SM1', use), true);
  assert.equal(await messageFailed(OWNER_ID, 'SM1', use), false);
  assert.equal(await messageFailed('someone-else', 'SM2', use), false);
  assert.deepEqual(emails, ['Agent-O-Phone code: 123456']);
});
