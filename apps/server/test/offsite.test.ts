import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

/** A small stand-in for S3: it keeps what it is given and refuses requests that aren't signed. */
const kept = new Map<string, { body: Buffer; at: Date }>();
let down = 0, missing = 404, lengths: Array<string | undefined> = [];
const s3 = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c)).on('end', () => {
    if (!/^AWS4-HMAC-SHA256 Credential=test-key\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=.*host.*, Signature=[0-9a-f]{64}$/.test(req.headers.authorization ?? '')) { res.writeHead(403).end('SignatureDoesNotMatch'); return; }
    if (down) { res.writeHead(down).end('<Error>no such bucket</Error>'); return; }
    const name = req.url!, had = kept.get(name);
    if (req.method === 'PUT') { lengths.push(req.headers['content-length']); kept.set(name, { body: Buffer.concat(chunks), at: new Date() }); res.end(); return; }
    if (!had) { res.writeHead(missing).end(); return; }
    res.writeHead(200, { 'last-modified': had.at.toUTCString() }).end(req.method === 'HEAD' ? undefined : had.body);
  });
});
await new Promise<void>((r) => s3.listen(0, '127.0.0.1', r));
const SETTINGS = { NODE_ENV: 'test', BACKUP_S3_URL: `http://127.0.0.1:${(s3.address() as AddressInfo).port}/my-bucket/`, BACKUP_S3_REGION: 'auto', BACKUP_S3_KEY: 'test-key', BACKUP_S3_SECRET: 'test-secret', BACKUP_PASSWORD: 'a long password for tests' };
Object.assign(process.env, SETTINGS, { OWNER_PHONE_NUMBER: '+15550000001', OWNER_NAME: 'Zebra Owner' });

const { ensureOwner } = await import('../src/core/users.ts');
const { run } = await import('../src/db/index.ts');
const { backUp, backupsLate } = await import('../src/jobs/housekeeping.ts');
const { fetchOffsite, listOffsite, lock, offsiteName, offsiteOn, sendOffsite, unlockCopy } = await import('../src/jobs/offsite.ts');
const { preflight } = await import('../src/core/preflight.ts');
const { config } = await import('../src/config.ts');
const { buildApp } = await import('../src/index.ts');
ensureOwner();

const dir = mkdtempSync(join(tmpdir(), 'agent-o-phone-offsite-')), at = (f: string) => join(dir, f);
after(() => { s3.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { kept.clear(); down = 0; missing = 404; lengths = []; });
const owner = (file: string) => { const db = new DatabaseSync(file, { readOnly: true }); try { return (db.prepare('SELECT name FROM users').get() as { name: string }).name; } finally { db.close(); } };

test('a copy goes away locked and comes back the same', async () => {
  assert.ok(offsiteOn());
  const file = await backUp(dir);
  assert.ok(readFileSync(file).includes('Zebra Owner'), 'the check below only means something if the name is in the file');
  await sendOffsite(file);
  const [name, { body }] = [...kept][0]!;
  assert.equal(name, `/my-bucket/${offsiteName()}`);
  assert.ok(!body.includes('Zebra Owner') && !body.includes('SQLite format'));
  assert.equal(lengths[0], String(body.length), 'S3 refuses uploads that do not say how long they are');
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.enc')), [], 'nothing is left behind');
  await fetchOffsite((await listOffsite())[0]!.name, at('away.enc'));
  await unlockCopy(at('away.enc'), at('back.db'), config.BACKUP_PASSWORD!);
  assert.deepEqual(readFileSync(at('back.db')), readFileSync(file));
  assert.equal(owner(at('back.db')), 'Zebra Owner');
});

test('a key that may not list the bucket still finds the copies', async () => {
  writeFileSync(at('one.db'), 'data'); await sendOffsite(at('one.db')); missing = 403;
  assert.deepEqual((await listOffsite()).map((c) => c.name), [offsiteName()]);
});

test('there are never more than seven copies away', () => {
  const names = Array.from({ length: 30 }, (_, i) => offsiteName(new Date(Date.UTC(2026, 11, 1 + i))));
  assert.equal(new Set(names).size, 7);
  assert.equal(offsiteName(new Date('2026-12-26T23:59:00Z')), 'agent-o-phone-saturday.db.gz.enc');
});

test('a wrong password, a changed byte or a cut file gives nothing, and no file is overwritten', async () => {
  writeFileSync(at('plain'), 'x'.repeat(200_000)); await lock(at('plain'), at('sealed'), 'right password');
  await unlockCopy(at('sealed'), at('good'), 'right password');
  assert.equal(readFileSync(at('good'), 'utf8').length, 200_000);
  await assert.rejects(unlockCopy(at('sealed'), at('good'), 'right password'), /already exists/);
  assert.equal(readFileSync(at('good'), 'utf8').length, 200_000);
  await assert.rejects(unlockCopy(at('sealed'), at('no'), 'wrong password'), /password is wrong/);
  const bytes = readFileSync(at('sealed')); bytes[60]! ^= 1; writeFileSync(at('changed'), bytes);
  await assert.rejects(unlockCopy(at('changed'), at('no'), 'right password'), /damaged/);
  writeFileSync(at('cut'), readFileSync(at('sealed')).subarray(0, 100));
  await assert.rejects(unlockCopy(at('cut'), at('no'), 'right password'), /damaged/);
  writeFileSync(at('else'), 'just some text that is long enough to be read as a file of ours, but is not');
  await assert.rejects(unlockCopy(at('else'), at('no'), 'right password'), /not an Agent-O-Phone backup/);
  assert.ok(!existsSync(at('no')));
});

test('a refused upload is an error, not a silent success', async () => {
  writeFileSync(at('small.db'), 'data'); down = 403;
  await assert.rejects(sendOffsite(at('small.db')), /answered 403/);
  await assert.rejects(listOffsite(), /answered 403/);
  assert.ok(!existsSync(at('small.db.enc')));
});

test('the restore command writes a checked copy and leaves everything else alone', async () => {
  await sendOffsite(await backUp(dir));
  const cwd = mkdtempSync(join(tmpdir(), 'agent-o-phone-restore-'));
  const restore = (...args: string[]) => new Promise<{ code: number | null; out: string }>((done) => {
    const p = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../scripts/restore-backup.ts', import.meta.url)), ...args], { cwd, env: { ...process.env, ...SETTINGS } });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; }); p.on('close', (code) => done({ code, out }));
  });
  try {
    const r = await restore();
    assert.equal(r.code, 0, r.out); assert.match(r.out, /undamaged, 1 people/);
    const files = readdirSync(cwd);
    assert.equal(files.length, 1, files.join()); assert.match(files[0]!, /^agent-o-phone-restored-\d{4}-\d\d-\d\d\.db$/);
    assert.equal(owner(join(cwd, files[0]!)), 'Zebra Owner');
    const twice = await restore();
    assert.equal(twice.code, 1); assert.match(twice.out, /already exists/);
    assert.match((await restore('nosuchday')).out, /No copy from nosuchday/);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('the server says when copies stop being made, and refuses half a setup', async () => {
  assert.equal(backupsLate(), false, 'a new server has none yet');
  run("INSERT OR REPLACE INTO kv (key, value) VALUES ('backup:last', ?)", new Date(Date.now() - 3 * 86_400_000).toISOString());
  const app = await buildApp(), ready = () => app.inject({ url: '/ready' });
  assert.deepEqual([(await ready()).statusCode, (await ready()).json().backups], [503, 'late']);
  run("UPDATE kv SET value = ? WHERE key = 'backup:last'", new Date(Date.now() - 2 * 86_400_000).toISOString());
  assert.equal((await ready()).statusCode, 200);
  assert.match((await app.inject({ url: '/privacy' })).body, /storage company/);
  await app.close();
  const stops = (over: object) => preflight({ ...config, ...over }).stop.filter((s) => /BACKUP/.test(s)).length;
  assert.deepEqual([stops({}), stops({ BACKUP_PASSWORD: undefined }), stops({ BACKUP_PASSWORD: 'short' }), stops({ BACKUP_S3_URL: undefined, BACKUP_S3_KEY: undefined, BACKUP_S3_SECRET: undefined, BACKUP_PASSWORD: undefined })], [0, 1, 1, 0]);
});
