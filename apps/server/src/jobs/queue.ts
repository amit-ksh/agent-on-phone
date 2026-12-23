import { all, now, one, run } from '../db/index.ts';

/** Durable DB-backed job queue: work survives hangups and restarts. One process, polled every second. */
type Handler = (payload: any) => Promise<void>;
const handlers = new Map<string, Handler>();

export function registerJob(kind: string, fn: Handler) {
  handlers.set(kind, fn);
}

export function enqueue(kind: string, payload: object, opts: { delaySeconds?: number; maxAttempts?: number } = {}) {
  const runAt = new Date(Date.now() + (opts.delaySeconds ?? 0) * 1000).toISOString();
  run('INSERT INTO jobs (kind, payload_json, run_at, max_attempts) VALUES (?,?,?,?)', kind, JSON.stringify(payload), runAt, opts.maxAttempts ?? 5);
}

/** Like enqueue, but does nothing if the same job is already waiting to start. */
export function enqueueOnce(kind: string, payload: object, opts: { delaySeconds?: number; maxAttempts?: number } = {}) {
  if (!one('SELECT 1 FROM jobs WHERE kind = ? AND payload_json = ? AND done_at IS NULL AND attempts = 0', kind, JSON.stringify(payload))) enqueue(kind, payload, opts);
}

let timer: NodeJS.Timeout | undefined;
let running = 0;
const MAX_CONCURRENCY = 4;

async function tick() {
  while (running < MAX_CONCURRENCY) {
    const t = now();
    const job = one<{ id: number; kind: string; payload_json: string; attempts: number; max_attempts: number }>(
      `SELECT id, kind, payload_json, attempts, max_attempts FROM jobs
        WHERE done_at IS NULL AND run_at <= ? AND (locked_until IS NULL OR locked_until < ?) AND attempts < max_attempts
        ORDER BY run_at LIMIT 1`, t, t);
    if (!job) return;
    const lock = new Date(Date.now() + 5 * 60_000).toISOString();
    const claimed = run('UPDATE jobs SET locked_until = ?, attempts = attempts + 1 WHERE id = ? AND (locked_until IS NULL OR locked_until < ?)', lock, job.id, t);
    if (claimed.changes !== 1) continue;
    running++;
    void (async () => {
      try {
        const h = handlers.get(job.kind);
        if (!h) throw new Error(`no handler for ${job.kind}`);
        await h(JSON.parse(job.payload_json));
        run('UPDATE jobs SET done_at = ?, locked_until = NULL WHERE id = ?', now(), job.id);
      } catch (e) {
        const backoff = Math.min(300, 5 * 2 ** job.attempts);
        run('UPDATE jobs SET last_error = ?, locked_until = NULL, run_at = ? WHERE id = ?', String((e as Error).stack ?? e).slice(0, 2000), new Date(Date.now() + backoff * 1000).toISOString(), job.id);
        console.error(`[job ${job.kind}#${job.id}] attempt ${job.attempts + 1} failed:`, (e as Error).message);
      } finally {
        running--;
      }
    })();
  }
}

export function startQueue(intervalMs = 1000) {
  timer ??= setInterval(() => void tick().catch((e) => console.error('[queue]', e)), intervalMs);
}
export const stopQueue = () => timer && clearInterval(timer);
export const pendingJobs = () => all('SELECT kind, run_at, attempts, last_error FROM jobs WHERE done_at IS NULL ORDER BY run_at');

/** Runs due jobs of the given kinds one by one, in this process (tests and scripts). Returns how many ran. */
export async function drainJobs(kinds: string[]) {
  let ran = 0;
  for (;;) {
    const job = one<{ id: number; kind: string; payload_json: string }>(
      `SELECT id, kind, payload_json FROM jobs WHERE done_at IS NULL AND run_at <= ? AND kind IN (${kinds.map(() => '?').join(',')}) ORDER BY id LIMIT 1`, now(), ...kinds);
    if (!job) return ran;
    run('UPDATE jobs SET done_at = ? WHERE id = ?', now(), job.id);
    await handlers.get(job.kind)?.(JSON.parse(job.payload_json));
    ran++;
  }
}
