import { config } from '../config.ts';
import { all, flush, now, one, run } from '../db/index.ts';

/** Durable DB-backed job queue: work survives hangups and restarts. One process, polled every second. */
type Handler = (payload: any) => Promise<void>;
const handlers = new Map<string, Handler>();

export function registerJob(kind: string, fn: Handler) {
  handlers.set(kind, fn);
}

/** Whose work a job is, from whatever it's about. */
function whose(p: { userId?: string; taskId?: string; approvalId?: string; goalId?: string }): string | null {
  const at = (table: string, id?: string) => (id ? one<{ user_id: string }>(`SELECT user_id FROM ${table} WHERE id = ?`, id)?.user_id : undefined);
  return p.userId ?? at('tasks', p.taskId) ?? at('approvals', p.approvalId) ?? at('goals', p.goalId) ?? null;
}

export function enqueue(kind: string, payload: object, opts: { delaySeconds?: number; maxAttempts?: number } = {}) {
  const runAt = new Date(Date.now() + (opts.delaySeconds ?? 0) * 1000).toISOString();
  run('INSERT INTO jobs (kind, payload_json, run_at, max_attempts, user_id) VALUES (?,?,?,?,?)', kind, JSON.stringify(payload), runAt, opts.maxAttempts ?? 5, whose(payload));
}

/** Like enqueue, but does nothing if the same job is already waiting to start. */
export function enqueueOnce(kind: string, payload: object, opts: { delaySeconds?: number; maxAttempts?: number } = {}) {
  if (!one('SELECT 1 FROM jobs WHERE kind = ? AND payload_json = ? AND done_at IS NULL AND attempts = 0', kind, JSON.stringify(payload))) enqueue(kind, payload, opts);
}

let timer: NodeJS.Timeout | undefined;
let heart: NodeJS.Timeout | undefined;
let disk: NodeJS.Timeout | undefined;
/**
 * Jobs being done now. A lock is short and renewed while the work goes on, so a task that takes ten minutes is never
 * picked up a second time, and one whose server died is picked up again soon after.
 */
const held = new Map<number, Promise<void>>();
const LOCK_MS = 2 * 60_000;
const BEAT_MS = 30_000;
const lockUntil = () => new Date(Date.now() + LOCK_MS).toISOString();
export const renewLocks = () => { for (const id of held.keys()) run('UPDATE jobs SET locked_until = ? WHERE id = ? AND done_at IS NULL', lockUntil(), id); };
const MAX_CONCURRENCY = config.TASKS_AT_ONCE + 5;
/** Work that takes minutes. It never fills every place, and one person gets at most two, so everyone else still gets a turn. */
const LONG = "('task.run','recipe.learn')";
const MAX_LONG = config.TASKS_AT_ONCE;
const LONG_PER_USER = 2;
const longNow = new Map<number, string | null>();
const busyUsers = () => { const n = new Map<string, number>(); for (const u of longNow.values()) if (u) n.set(u, (n.get(u) ?? 0) + 1); return [...n].filter(([, x]) => x >= LONG_PER_USER).map(([u]) => u); };

/** The next job to start, oldest first. */
export function nextJob(busy: string[], longFull: boolean) {
  const t = now();
  return one<{ id: number; kind: string; payload_json: string; attempts: number; max_attempts: number; user_id: string | null }>(
    `SELECT id, kind, payload_json, attempts, max_attempts, user_id FROM jobs
      WHERE done_at IS NULL AND run_at <= ? AND (locked_until IS NULL OR locked_until < ?) AND attempts < max_attempts
        AND NOT (kind IN ${LONG} AND (${longFull ? 1 : 0} OR user_id IN (SELECT value FROM json_each(?))))
      ORDER BY run_at LIMIT 1`, t, t, JSON.stringify(busy));
}

export async function tick() {
  while (held.size < MAX_CONCURRENCY) {
    const t = now();
    const job = nextJob(busyUsers(), longNow.size >= MAX_LONG);
    if (!job) return;
    const claimed = run('UPDATE jobs SET locked_until = ?, attempts = attempts + 1 WHERE id = ? AND (locked_until IS NULL OR locked_until < ?)', lockUntil(), job.id, t);
    if (claimed.changes !== 1) continue;
    if (LONG.includes(`'${job.kind}'`)) longNow.set(job.id, job.user_id);
    held.set(job.id, (async () => {
      await null; // so the job is in `held` before it can finish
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
        held.delete(job.id);
        longNow.delete(job.id);
      }
    })());
  }
}

export function startQueue(intervalMs = 1000) {
  timer ??= setInterval(() => void tick().catch((e) => console.error('[queue]', e)), intervalMs);
  heart ??= setInterval(renewLocks, BEAT_MS);
  disk ??= setInterval(flush, 1000);
}

/** Starts nothing new and waits for what is being done. Whatever isn't finished in time is free for the next server at once. */
export async function stopQueue(waitMs = 0): Promise<number> {
  clearInterval(timer);
  timer = undefined;
  const until = Date.now() + waitMs;
  while (held.size && Date.now() < until) await Promise.race([...held.values(), new Promise((r) => setTimeout(r, Math.max(1, until - Date.now())))]);
  clearInterval(heart);
  heart = undefined;
  for (const id of held.keys()) run('UPDATE jobs SET locked_until = NULL WHERE id = ?', id);
  clearInterval(disk);
  disk = undefined;
  flush();
  return held.size;
}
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
