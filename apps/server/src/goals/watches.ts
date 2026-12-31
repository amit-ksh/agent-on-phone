/**
 * Pages and searches a goal keeps an eye on. context.dev checks them on a schedule; Agent-O-Phone collects what changed
 * every few minutes and runs the goal early, so it reacts to a change instead of waiting for the next run.
 * Polling (rather than webhooks) means it works without a public URL and there is no signing secret to keep.
 */
import { config } from '../config.ts';
import { all, now, one, run } from '../db/index.ts';
import { contextDev } from '../agent/web.ts';
import { enqueue, registerJob } from '../jobs/queue.ts';
import type { GoalPlan, GoalRow } from './index.ts';

type Watch = GoalPlan['watch'][number];
export interface Change { id: string; monitorId: string; at: string; title: string; summary: string; url: string | null }

/** The parts of context.dev's monitors Agent-O-Phone uses (tests swap this for a fake). */
export interface Monitors {
  create(name: string, w: Watch): Promise<string>;
  remove(monitorId: string): Promise<void>;
  changes(since: string): Promise<Change[]>;
}
const live: Monitors = {
  async create(name, w) {
    const m = await contextDev().monitors.create({
      name, tags: ['agent-o-phone'],
      target: w.url ? { type: 'page', url: w.url, instructions: w.look_for } : { type: 'search', query: w.search!, instructions: w.look_for },
      ...(w.url ? { change_detection: { type: 'semantic' as const } } : {}),
      schedule: w.url ? { type: 'interval', frequency: 6, unit: 'hours' } : { type: 'interval', frequency: 1, unit: 'days' },
    });
    return m.id;
  },
  async remove(id) {
    await contextDev().monitors.delete(id).catch((e: { status?: number }) => { if (e.status !== 404) throw e; });
  },
  async changes(since) {
    const r = await contextDev().monitors.listAccountChanges({ tag: 'agent-o-phone', since, limit: 100 });
    return r.data.map((c) => ({ id: c.id, monitorId: c.monitor_id, at: c.detected_at, title: c.title ?? '', summary: c.summary ?? '', url: ('url' in c ? c.url : null) ?? null }));
  },
};
let monitors: Monitors = live;
/** Ends one monitor that no goal needs any more. */
export const stopWatching = (monitorId: string) => monitors.remove(monitorId);
export const setMonitors = (m: Monitors) => { monitors = m; };

interface WatchRow { monitor_id: string; goal_id: string; label: string; seen_until: string; changes_json: string }
const watchesOf = (goalId: string) => all<WatchRow>('SELECT * FROM goal_watches WHERE goal_id = ?', goalId);

const POLL_S = 10 * 60;
const MIN_GAP_MS = 3600_000; // a noisy page can start at most one early run an hour
const LOOKBACK_MS = 7 * 86_400_000;

/** Changes not yet given to a run, and marks them as given. */
export function takeChanges(goalId: string): string[] {
  const lines = watchesOf(goalId).flatMap((w) => (JSON.parse(w.changes_json) as string[]).map((c) => `${w.label}: ${c}`));
  if (lines.length) run("UPDATE goal_watches SET changes_json = '[]' WHERE goal_id = ?", goalId);
  return lines.slice(0, 10);
}

/** Makes the monitors match the goal: running goals have them, paused and stopped ones don't. Safe to repeat. */
async function sync(goal: GoalRow, wanted: Watch[]) {
  const existing = watchesOf(goal.id);
  if (goal.status !== 'running') {
    for (const w of existing) {
      await monitors.remove(w.monitor_id);
      run('DELETE FROM goal_watches WHERE monitor_id = ?', w.monitor_id);
    }
    return;
  }
  for (const w of wanted) {
    const label = w.url ?? `Search "${w.search}"`;
    if (existing.some((x) => x.label === label)) continue;
    const id = await monitors.create(`Agent-O-Phone ${goal.id}`, w);
    run('INSERT INTO goal_watches (monitor_id, goal_id, label, seen_until) VALUES (?,?,?,?)', id, goal.id, label, now());
  }
}

/** Collects new changes and starts an early run for each goal that has some. */
async function poll() {
  const rows = all<WatchRow>('SELECT * FROM goal_watches');
  if (!rows.length) return;
  for (const c of (await monitors.changes(new Date(Date.now() - LOOKBACK_MS).toISOString())).sort((a, b) => a.at.localeCompare(b.at))) {
    const w = one<WatchRow>('SELECT * FROM goal_watches WHERE monitor_id = ?', c.monitorId);
    if (!w || c.at <= w.seen_until) continue;
    const text = `${c.title}. ${c.summary}${c.url ? ` (${c.url})` : ''}`.slice(0, 500);
    run('UPDATE goal_watches SET seen_until = ?, changes_json = ? WHERE monitor_id = ?', c.at, JSON.stringify([...(JSON.parse(w.changes_json) as string[]), text].slice(-5)), w.monitor_id);
  }
  const due = all<{ id: string }>(
    `SELECT g.id FROM goals g WHERE g.status = 'running' AND (g.last_run_at IS NULL OR g.last_run_at < ?)
      AND EXISTS (SELECT 1 FROM goal_watches w WHERE w.goal_id = g.id AND w.changes_json != '[]')`, new Date(Date.now() - MIN_GAP_MS).toISOString());
  for (const g of due) enqueue('goal.run', { goalId: g.id, manual: true });
}

export function registerWatchJobs(getGoal: (id: string) => GoalRow | undefined, wantedBy: (g: GoalRow) => Watch[]) {
  registerJob('goal.watch', async ({ goalId }) => {
    const g = getGoal(goalId);
    if (g && (config.CONTEXT_DEV_API_KEY || monitors !== live)) await sync(g, wantedBy(g));
  });
  registerJob('watch.poll', async () => {
    // Always books the next poll, so one failed check never ends the watching.
    try { await poll(); } catch (e) { console.error('[watch.poll]', (e as Error).message); }
    if (all('SELECT 1 FROM goal_watches LIMIT 1').length) enqueue('watch.poll', {}, { delaySeconds: POLL_S });
  });
}

/** Call whenever a goal starts, pauses, resumes or stops. */
export function syncWatches(goalId: string) {
  enqueue('goal.watch', { goalId });
  if (!one("SELECT 1 FROM jobs WHERE kind = 'watch.poll' AND done_at IS NULL")) enqueue('watch.poll', {}, { delaySeconds: POLL_S });
}
