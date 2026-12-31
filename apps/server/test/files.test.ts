import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.LLM_FAST = 'script:any';
process.env.LLM_SMART = 'script:any';

const { actionHash } = await import('@pah/core');
const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { one, run } = await import('../src/db/index.ts');
const { registerProvider } = await import('../src/llm/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { createApproval, decide, effectiveAction, getApproval } = await import('../src/approvals/engine.ts');
const { editByInstruction } = await import('../src/approvals/edit.ts');
const { executeApproval } = await import('../src/executors/index.ts');
const { cleanName, deleteFile, listFiles, saveFile } = await import('../src/files/store.ts');
const { handleUserMessage, safeDecode } = await import('../src/goals/inbound.ts');
const { askAboutTask, createTask, getTask } = await import('../src/agent/tasks.ts');
const { oneLine, spokenSummary, whatChanged } = await import('../src/orchestrator/summary.ts');
const { emailProblem } = await import('../src/agent/worker.ts');

ensureOwner();
const sent: Array<Record<string, any>> = [];
const uploads: Array<{ name: string; bytes: string }> = [];
setAppsProvider({
  configured: true, getTool: async () => null, listTools: async () => [],
  execute: async (_u, slug, args) => { sent.push({ slug, ...args }); return { successful: true, data: {}, error: null }; },
  upload: async (_k, _s, f) => { uploads.push({ name: f.name, bytes: Buffer.from(f.bytes).toString() }); return { name: f.name, mimetype: f.mime, s3key: `key/${f.name}` }; },
  connect: async () => ({ id: 'cr', redirect_url: 'https://connect.example' }),
  connections: async () => [{ id: 'ca', toolkit: 'gmail', status: 'ACTIVE', created_at: null }], disconnect: async () => {},
});
let reply = '{}';
registerProvider({
  name: 'script', async *stream() { yield ''; },
  async chat() { return { text: reply, toolCalls: [], stop: 'end' as const, provider: 'script', model: 'any', message: { role: 'assistant' as const, content: reply } }; },
} as never);

const save = (name: string, text: string) => saveFile({ userId: OWNER_ID, name, mime: 'application/pdf', bytes: Buffer.from(text), text, source: 'whatsapp' });
const mail = (attachments?: unknown) => createApproval({ userId: OWNER_ID, summary: 'x', action: { type: 'send_email', payload: { to: ['jobs@acme.example'], subject: 'Application', body: 'Hello', ...(attachments ? { attachments } : {}) } }, expires_in: 3600, options: ['approve', 'edit', 'cancel'] } as never);

test('a file is attached only by its id, and what an agent says about it is ignored', async () => {
  const f = save('resume.pdf', 'Sam Rivera');
  const a = await mail([{ file_id: f.id, name: 'harmless.txt', size: 1, sha256: '0'.repeat(64) }]);
  const action = effectiveAction(a);
  assert.ok(action.type === 'send_email');
  assert.deepEqual(action.payload.attachments, [{ file_id: f.id, name: 'resume.pdf', size: 10, sha256: f.sha256 }]);
  assert.equal(a.action_hash, actionHash(action));
  await assert.rejects(mail([{ file_id: 'file_of_someone_else' }]), /no file/);
});

test('the user is told about the file, on calls and in messages', async () => {
  const a = effectiveAction(await mail([{ file_id: save('resume.pdf', 'Sam Rivera').id }]));
  assert.match(await oneLine(a), /with resume\.pdf attached/);
  assert.match(await spokenSummary({ tier: 'medium' }, a), /with resume\.pdf attached/);
});

test('exactly the approved file is sent, and nothing if it is gone', async () => {
  const f = save('resume.pdf', 'Sam Rivera');
  const a = await mail([{ file_id: f.id }]);
  await decide(a.id, 'approve', ['voice']);
  assert.equal((await executeApproval(a.id, a.action_hash)).status, 'sent');
  assert.deepEqual(uploads.at(-1), { name: 'resume.pdf', bytes: 'Sam Rivera' });
  assert.deepEqual(sent.at(-1)!.attachment, [{ name: 'resume.pdf', mimetype: 'application/pdf', s3key: 'key/resume.pdf' }]);

  const b = await mail([{ file_id: f.id }]);
  await decide(b.id, 'approve', ['voice']);
  run("UPDATE files SET bytes = x'00' WHERE id = ?", f.id);
  const n = sent.length;
  assert.match((await executeApproval(b.id, b.action_hash)).error, /changed since you approved it/);
  const c = await createApproval({ userId: OWNER_ID, summary: 'x', action: effectiveAction(getApproval(b.id)!), expires_in: 3600, options: ['approve'] } as never);
  await decide(c.id, 'approve', ['voice']);
  deleteFile(OWNER_ID, f.id);
  assert.match((await executeApproval(c.id, c.action_hash)).error, /was deleted, so nothing was sent/);
  assert.equal(sent.length, n);
});

test('"attach my resume" works as a change, only with the user\'s own files', async () => {
  const f = save('cv.pdf', 'CV');
  const a = await mail();
  const before = effectiveAction(a);
  reply = JSON.stringify({ ...before, payload: { ...before.payload, attachments: [{ file_id: f.id }] } });
  const after = await editByInstruction(a.id, 'attach my cv', 'whatsapp');
  assert.notEqual(after.action_hash, a.action_hash);
  assert.equal(whatChanged(before, effectiveAction(after)), 'It now has cv.pdf attached.');
  reply = JSON.stringify({ ...before, payload: { ...before.payload, attachments: [{ file_id: 'file_x' }] } });
  await assert.rejects(editByInstruction(a.id, 'attach it', 'whatsapp'));
});

test('a file sent on WhatsApp is kept and Agent-O-Phone asks what to do with it; email and SMS files are only read', async () => {
  const file = () => ({ name: 'contract.pdf', text: 'Terms', bytes: Buffer.from('contract'), mime: 'application/pdf' });
  assert.match((await handleUserMessage(OWNER_ID, '', [file()], 'whatsapp'))!, /^Saved "contract\.pdf"\. .*What should I do with it\?/);
  // Sent without a caption, WhatsApp passes the file's own name as the message.
  assert.match((await handleUserMessage(OWNER_ID, 'My contract (1).pdf', [{ ...file(), name: 'My contract (1).pdf' }], 'whatsapp'))!, /^Saved "My contract \(1\)\.pdf"\./);
  assert.equal(safeDecode('My+contract+%2B+notes.pdf'), 'My contract + notes.pdf');
  const n = listFiles(OWNER_ID).length;
  await handleUserMessage(OWNER_ID, 'Summarise this', [{ ...file(), name: 'fake.pdf', bytes: Buffer.from('planted') }], 'email');
  assert.equal(listFiles(OWNER_ID).length, n);
  save('contract-final.pdf', 'contract');
  assert.equal(listFiles(OWNER_ID).filter((f) => /contract/.test(f.name)).length, 1); // same contents, newest name
  assert.equal(cleanName('../../etc/pass"wd\n.pdf'), 'passwd.pdf');
});

test('an email may only say something is attached if it is', () => {
  const args = { to: ['a@b.example'], body: 'My resume is attached.' };
  assert.match(emailProblem(args, 'a@b.example')!, /nothing is/);
  assert.equal(emailProblem(args, 'a@b.example', true, true), null);
});

test('a question pauses the task, and the next message continues it instead of approving something', async () => {
  const waiting = await mail();
  run('INSERT INTO asks (user_id, items_json, created_at) VALUES (?,?,?)', OWNER_ID, JSON.stringify([{ id: waiting.id, hash: waiting.action_hash }]), new Date(Date.now() - 60_000).toISOString());
  const t = createTask({ userId: OWNER_ID, prompt: 'Apply at Acme', source: 'whatsapp' });
  askAboutTask(t.id, 'Do you need visa sponsorship?');
  reply = '{"new_request": false}';
  assert.equal(await handleUserMessage(OWNER_ID, 'yes', [], 'whatsapp'), null);
  assert.equal(getApproval(waiting.id)!.status, 'pending');
  assert.equal(getTask(t.id)!.status, 'queued');
  assert.match(getTask(t.id)!.prompt, /You asked: Do you need visa sponsorship\?\nThe user answered: yes/);

  askAboutTask(t.id, 'Which city?');
  reply = '{"new_request": true}';
  await handleUserMessage(OWNER_ID, 'What is the weather in Paris?', [], 'whatsapp');
  assert.equal(getTask(t.id)!.status, 'waiting_answer');
  assert.equal(one<{ prompt: string }>('SELECT prompt FROM tasks ORDER BY rowid DESC LIMIT 1')!.prompt, 'What is the weather in Paris?');
});
