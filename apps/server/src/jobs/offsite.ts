import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { appendFileSync, createReadStream, createWriteStream, openAsBlob, rmSync, statSync, writeFileSync } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { AwsClient } from 'aws4fetch';
import { config } from '../config.ts';

/**
 * A second copy of the daily backup, somewhere else: any S3-compatible storage (AWS, Cloudflare R2, Backblaze). It is
 * locked with BACKUP_PASSWORD before it leaves, so the storage company can't read it, and nobody can without it.
 *
 * There is one file per weekday, written over a week later, so nothing older than what people were told stays around.
 */
export const offsiteOn = () => !!(config.BACKUP_S3_URL && config.BACKUP_S3_KEY && config.BACKUP_S3_SECRET && config.BACKUP_PASSWORD);

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export const offsiteName = (d = new Date()) => `agent-o-phone-${DAYS[d.getUTCDay()]}.db.gz.enc`;
const at = (name: string) => `${config.BACKUP_S3_URL!.replace(/\/+$/, '')}/${name}`;
const s3 = () => new AwsClient({ accessKeyId: config.BACKUP_S3_KEY!, secretAccessKey: config.BACKUP_S3_SECRET!, region: config.BACKUP_S3_REGION, service: 's3', retries: 3 });

const MAGIC = Buffer.from('AOPBACK1'), SALT = 16, IV = 12, TAG = 16, HEAD = MAGIC.length + SALT + IV;
const lockKey = (password: string, salt: Buffer) => scryptSync(password, salt, 32);

export async function lock(from: string, to: string, password: string) {
  const salt = randomBytes(SALT), iv = randomBytes(IV), cipher = createCipheriv('aes-256-gcm', lockKey(password, salt), iv);
  writeFileSync(to, Buffer.concat([MAGIC, salt, iv]));
  await pipeline(createReadStream(from), createGzip(), cipher, createWriteStream(to, { flags: 'a' }));
  appendFileSync(to, cipher.getAuthTag());
}

/** Unlocks a copy, or leaves nothing behind if the password is wrong or the file was damaged or changed. */
export async function unlockCopy(from: string, to: string, password: string) {
  const size = statSync(from).size, head = Buffer.alloc(HEAD), tag = Buffer.alloc(TAG);
  const f = await openFile(from);
  try { await f.read(head, 0, HEAD, 0); if (size > HEAD + TAG) await f.read(tag, 0, TAG, size - TAG); } finally { await f.close(); }
  if (size <= HEAD + TAG || !head.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('This is not an Agent-O-Phone backup.');
  const key = lockKey(password, head.subarray(MAGIC.length, MAGIC.length + SALT));
  const decipher = createDecipheriv('aes-256-gcm', key, head.subarray(MAGIC.length + SALT)).setAuthTag(tag);
  try { await pipeline(createReadStream(from, { start: HEAD, end: size - TAG - 1 }), decipher, createGunzip(), createWriteStream(to, { flags: 'wx' })); }
  catch (e) {
    if ((e as { code?: string }).code === 'EEXIST') throw new Error(`${to} already exists.`);
    rmSync(to, { force: true });
    throw new Error('The password is wrong, or the backup is damaged.');
  }
}

/** Sends today's copy away. */
export async function sendOffsite(file: string) {
  const sealed = `${file}.enc`;
  try {
    await lock(file, sealed, config.BACKUP_PASSWORD!);
    const res = await s3().fetch(at(offsiteName()), { method: 'PUT', body: await openAsBlob(sealed), signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok) throw new Error(`the storage answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  } finally { rmSync(sealed, { force: true }); }
}

/** The copies that are there, newest first. */
export async function listOffsite(): Promise<Array<{ name: string; at: Date }>> {
  const found = await Promise.all(DAYS.map(async (d) => {
    const name = `agent-o-phone-${d}.db.gz.enc`, res = await s3().fetch(at(name), { method: 'HEAD' });
    if (!res.ok && res.status !== 404 && res.status !== 403) throw new Error(`The storage answered ${res.status}.`);
    return res.ok ? { name, at: new Date(res.headers.get('last-modified') ?? 0) } : res.status;
  }));
  // AWS says 403 for a day that has no copy yet when the key may not list the bucket, so only all of them mean trouble.
  if (found.every((x) => x === 403)) throw new Error('The storage answered 403. Check BACKUP_S3_URL and the key.');
  return found.filter((x) => typeof x === 'object').sort((a, b) => b.at.getTime() - a.at.getTime());
}

export async function fetchOffsite(name: string, to: string) {
  const res = await s3().fetch(at(name));
  if (!res.ok || !res.body) throw new Error(`The storage answered ${res.status}.`);
  await pipeline(res.body, createWriteStream(to));
}
