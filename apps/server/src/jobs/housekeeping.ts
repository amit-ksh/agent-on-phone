import { backup } from 'node:sqlite';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, isProd } from '../config.ts';
import { db, one, run } from '../db/index.ts';
import { forgetOld } from '../signup/index.ts';
import { offsiteOn, sendOffsite } from './offsite.ts';
import { enqueue, enqueueOnce, registerJob } from './queue.ts';

/**
 * Once a day: a copy of the database, and what no longer needs to be kept is removed. What people were told about how
 * long things stay (core/legal.ts) is true because of this file, so change both together.
 */
export const KEEP_DAYS = 30;
const JOB_DAYS = 7;
const CHAT_DAYS = 7;
/** Notifications stop on a device where the dashboard wasn't opened for this long. */
const DEVICE_DAYS = 60;
export const BACKUPS = 7;
const DAY_S = 24 * 3600;
const ago = (days: number) => new Date(Date.now() - days * DAY_S * 1000).toISOString();

export function tidy() {
  const old = ago(KEEP_DAYS);
  // Finished work carries message texts and file links in its details.
  run('DELETE FROM jobs WHERE done_at < ?', ago(JOB_DAYS));
  run('DELETE FROM jobs WHERE done_at IS NULL AND attempts >= max_attempts AND run_at < ?', old);
  // That a call or an email happened stays; what was said in it doesn't.
  run("UPDATE calls SET transcript_json = '[]' WHERE created_at < ? AND transcript_json != '[]'", old);
  run('UPDATE messages SET body = NULL WHERE created_at < ? AND body IS NOT NULL', old);
  run('DELETE FROM chat WHERE created_at < ?', ago(CHAT_DAYS));
  run('DELETE FROM outbox WHERE sent_at < ?', old);
  run('DELETE FROM held_messages WHERE created_at < ?', old);
  run("DELETE FROM asks WHERE status = 'closed' AND created_at < ?", old);
  run('DELETE FROM connect_links WHERE expires_at < ?', old);
  run('DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString());
  run("DELETE FROM kv WHERE (key LIKE 'signin:%' OR key LIKE 'email:%' OR key LIKE 'pay:%' OR key LIKE 'buy:%' OR key LIKE 'relay:%' OR key LIKE 'asked-from:%' OR key LIKE 'dash-unlock:%') AND json_extract(value, '$.expires') < ?", Date.now() - DAY_S * 1000);
  run("DELETE FROM kv WHERE key LIKE 'demo:%' AND value < ?", ago(1));
  run('DELETE FROM push_devices WHERE seen_at < ?', ago(DEVICE_DAYS));
  forgetOld();
}

const folder = () => resolve(fileURLToPath(new URL('../../', import.meta.url)), config.BACKUP_DIR);
const OURS = /^agent-o-phone-\d{4}-\d\d-\d\d\.db$/;

/** Copies the database while it is in use, a little at a time so calls aren't held up. Keeps the last few. */
export async function backUp(dir = folder()): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const to = join(dir, `agent-o-phone-${new Date().toISOString().slice(0, 10)}.db`), part = `${to}.part`;
  rmSync(part, { force: true });
  await backup(db, part, { rate: 200 });
  renameSync(part, to);
  // Only copies made here are ever removed; anything else in the folder is someone's own.
  for (const f of readdirSync(dir).filter((x) => OURS.test(x)).sort().slice(0, -BACKUPS)) rmSync(join(dir, f));
  return to;
}

/** Whether the daily copies have stopped being made. Says nothing before the first one. */
export const backupsLate = (at = Date.now()) => { const last = one<{ value: string }>("SELECT value FROM kv WHERE key = 'backup:last'")?.value; return !!last && at - Date.parse(last) > 2.5 * DAY_S * 1000; };

export function registerHousekeeping() {
  registerJob('housekeeping', async () => {
    enqueue('housekeeping', {}, { delaySeconds: DAY_S, maxAttempts: 3 });
    tidy();
    if (!isProd) return;
    try {
      const file = await backUp();
      if (offsiteOn()) await sendOffsite(file);
      run("INSERT OR REPLACE INTO kv (key, value) VALUES ('backup:last', ?)", new Date().toISOString());
    } catch (e) { console.error('[backup] FAILED:', (e as Error).message); }
  });
  enqueueOnce('housekeeping', {}, { delaySeconds: 120, maxAttempts: 3 });
}
