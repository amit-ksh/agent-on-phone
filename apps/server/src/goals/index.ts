/**
 * Long-running goals ("help me get a new job", "chase my unpaid invoices every Monday").
 *
 * The agent plans each goal itself: what it needs to ask, which apps it needs, how often to run and what each
 * run does. kerr asks for the missing pieces on WhatsApp (or email), sends sign-in links for missing apps, then
 * runs the goal on its schedule until the user says stop. Every run is an ordinary task, so risk levels,
 * approvals, receipts and run-once all apply; a goal's approvals are reviewed together in one call.
 */
import { z } from 'zod';
import { all, newId, now, one, run } from '../db/index.ts';
import { createTask, taskEvent } from '../agent/tasks.ts';
import { getUser } from '../core/users.ts';
import { enqueue, registerJob } from '../jobs/queue.ts';
import { chatJson } from '../llm/index.ts';
import { messageUser } from '../notify/index.ts';
import { placeCall } from '../voice/calls.ts';
import { APP_CATALOGUE, appName } from '../integrations/apps.ts';
import { offerConnect } from '../integrations/connect.ts';
import { activeConnections } from '../integrations/tools.ts';
import { registerWatchJobs, syncWatches, takeChanges } from './watches.ts';
import type { InboundFile } from '../agent/files.ts';

export const GoalPlan = z.object({
  title: z.string().min(3).max(80),
  cadence: z.enum(['hourly', 'daily', 'weekly']).default('daily'),
  needs: z.array(z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/), question: z.string().max(200), file: z.boolean().default(false) })).max(6).default([]),
  apps: z.array(z.string()).max(5).default([]),
  each_run: z.string().min(10).max(1500),
  max_actions_per_run: z.number().int().min(1).max(10).default(5),
  stop_when: z.string().max(200).optional(),
  watch: z.array(z.object({
    url: z.string().regex(/^https?:\/\//).max(500).optional(),
    search: z.string().min(3).max(200).optional(),
    look_for: z.string().min(3).max(300),
  }).refine((w) => !!w.url !== !!w.search, 'give a url or a search')).max(2).default([]),
});
export type GoalPlan = z.infer<typeof GoalPlan>;

export type GoalStatus = 'setting_up' | 'running' | 'paused' | 'stopped';
export interface GoalRow {
  id: string; user_id: string; title: string; request: string; plan_json: string; answers_json: string; memory_json: string;
  status: GoalStatus; last_asked: string | null; next_run_at: string | null; last_run_at: string | null; runs: number; created_at: string;
}

const APP_IDS = APP_CATALOGUE.map((a) => a.toolkit);
const CADENCE_S: Record<GoalPlan['cadence'], number> = { hourly: 3600, daily: 86_400, weekly: 7 * 86_400 };
const REVIEW_DELAY_S = 10 * 60;

export const getGoal = (id: string) => one<GoalRow>('SELECT * FROM goals WHERE id = ?', id);
export const planOf = (g: GoalRow) => GoalPlan.parse(JSON.parse(g.plan_json));
export const answersOf = (g: GoalRow) => JSON.parse(g.answers_json) as Record<string, string>;
export const memoryOf = (g: GoalRow) => JSON.parse(g.memory_json) as string[];
const setGoal = (id: string, fields: Partial<Pick<GoalRow, 'status' | 'answers_json' | 'memory_json' | 'last_asked' | 'next_run_at' | 'last_run_at'>>) => {
  const keys = Object.keys(fields);
  run(`UPDATE goals SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...Object.values(fields), now(), id);
};

/* ── Planning ───────────────────────────────────────────── */

/**
 * Decides whether a request is an ongoing goal and, if so, plans it. One-off requests return null and stay tasks.
 * `force` (the dashboard's "New goal") always plans.
 */
export async function planGoal(request: string, force = false): Promise<GoalPlan | null> {
  // A cheap yes/no first, so ordinary tasks don't pay for planning.
  if (!force) {
    const d = await chatJson<{ ongoing: boolean }>('fast', [
      { role: 'system', content: 'Is this request an ongoing goal that should keep running over days or weeks until stopped (e.g. "help me get a new job", "chase my invoices every Monday", "keep looking for an apartment") or a one-off task (e.g. "email Priya", "what time does the Louvre open")? Reply JSON {"ongoing": true|false}.' },
      { role: 'user', content: request },
    ], 60);
    if (!d.ongoing) return null;
  }
  const r = await chatJson<{ is_goal: boolean } & Partial<GoalPlan>>('smart', [
    { role: 'system', content: `You plan work for kerr, an assistant that acts for a user and phones them before anything risky.
The request is an ongoing goal that keeps going over days or weeks until the user says stop. Set is_goal to false only if it clearly can't be one.
If it is a goal, return JSON: {"is_goal": true, "title": short title, "cadence": "hourly"|"daily"|"weekly",
"needs": [{"key": snake_case, "question": one short question for the user, "file": true if the answer is a document like a resume}] (only what you truly need and can't find yourself, at most 6),
"apps": app ids it must use, only from: ${APP_IDS.join(', ')} (e.g. gmail to email people as the user),
"each_run": precise instructions for one run (what to search, how to choose, what to draft, what to track),
"max_actions_per_run": how many actions needing approval one run may prepare (1-10),
"stop_when": when the goal is complete, if that's clear,
"watch": [{"url": a page the user named, or "search": a web search, "look_for": which change matters}] (at most 2; a change starts a run early. Only when reacting quickly helps, e.g. a price or a sold-out page; otherwise []. Never guess a url. With a watch, use a daily or weekly cadence)}.
Runs can search and read the web, and look up live jobs, flights, hotels, places, shop prices and stock prices.
Otherwise return {"is_goal": false}. Never plan anything that needs passwords, payments, or logging in to websites on the user's behalf.` },
    { role: 'user', content: request },
  ], 1200);
  if (!r.is_goal) return null;
  // A malformed watch is dropped rather than losing the whole plan.
  const watch = (Array.isArray(r.watch) ? r.watch : []).filter((w) => GoalPlan.shape.watch.safeParse([w]).success).slice(0, 2);
  const plan = GoalPlan.safeParse({ ...r, watch, stop_when: r.stop_when || undefined, apps: (r.apps ?? []).filter((a) => APP_IDS.includes(a)) });
  return plan.success ? plan.data : null;
}

export async function createGoal(userId: string, request: string, plan: GoalPlan) {
  const id = newId('goal');
  run('INSERT INTO goals (id, user_id, title, request, plan_json) VALUES (?,?,?,?,?)', id, userId, plan.title, request.slice(0, 4000), JSON.stringify(plan));
  await advanceSetup(id);
  return getGoal(id)!;
}

/* ── Setup: ask for what's missing, then start ──────────── */

/** Asks for whatever the goal still needs (answers, app sign-ins); starts it once nothing is missing. */
export async function advanceSetup(goalId: string) {
  const g = getGoal(goalId);
  if (!g || g.status !== 'setting_up') return;
  const plan = planOf(g);
  const answers = answersOf(g);
  const missingNeeds = plan.needs.filter((n) => !answers[n.key]);
  const connected = new Set((await activeConnections(g.user_id).catch(() => [])).map((c) => c.toolkit));
  const missingApps = plan.apps.filter((a) => !connected.has(a));

  if (!missingNeeds.length && !missingApps.length) {
    setGoal(goalId, { status: 'running', next_run_at: now(), last_asked: null });
    enqueue('goal.run', { goalId });
    if (plan.watch.length) syncWatches(goalId);
    await messageUser(g.user_id, `kerr: all set for "${g.title}". I'll work on it ${plan.cadence === 'hourly' ? 'every hour' : plan.cadence === 'weekly' ? 'every week' : 'every day'} and call you to approve anything I prepare. Reply STOP to end it or PAUSE to pause.`, { subject: `Started: ${g.title}` }).catch(() => {});
    return;
  }
  // Ask once for the current set of missing items; never repeat the same question set.
  const asking = JSON.stringify({ needs: missingNeeds.map((n) => n.key), apps: missingApps });
  if (g.last_asked === asking) return;
  setGoal(goalId, { last_asked: asking });
  const lines = missingNeeds.map((n, i) => `${i + 1}. ${n.question}${n.file ? ' (send the file here: PDF, Word, or a photo)' : ''}`);
  if (lines.length) {
    await messageUser(g.user_id, `kerr: to start "${g.title}" I need:\n${lines.join('\n')}\nReply here; one message with everything is fine.`, { subject: `A few questions for "${g.title}"` }).catch(() => {});
  }
  for (const app of missingApps) await offerConnect(g.user_id, app).catch(() => null);
}

/** Re-checks goals that are waiting for apps, e.g. right after the user connects one. */
export async function advanceSetupForUser(userId: string) {
  for (const g of all<{ id: string }>("SELECT id FROM goals WHERE user_id = ? AND status = 'setting_up'", userId)) await advanceSetup(g.id);
}

/** A reply to setup questions: maps it (and any files) onto the goal's needs, then continues setup. */
export async function answerSetup(goalId: string, text: string, files: InboundFile[] = []) {
  const g = getGoal(goalId)!;
  const plan = planOf(g);
  const answers = answersOf(g);
  const open = plan.needs.filter((n) => !answers[n.key]);
  // Files go to the first unanswered file question.
  for (const f of files) {
    const need = open.find((n) => n.file && !answers[n.key]);
    if (need) answers[need.key] = `[${f.name}]\n${f.text}`.slice(0, 20_000);
  }
  const textNeeds = open.filter((n) => !answers[n.key]);
  if (text.trim() && textNeeds.length) {
    const r = await chatJson<Record<string, string | null>>('fast', [
      { role: 'system', content: `Map the user's reply onto these questions. Return JSON with exactly these keys and the answer text, or null if the reply doesn't answer it: ${JSON.stringify(Object.fromEntries(textNeeds.map((n) => [n.key, n.question])))}` },
      { role: 'user', content: text.slice(0, 4000) },
    ], 600);
    for (const n of textNeeds) if (typeof r[n.key] === 'string' && r[n.key]!.trim()) answers[n.key] = r[n.key]!.trim().slice(0, 2000);
  }
  setGoal(goalId, { answers_json: JSON.stringify(answers), last_asked: null });
  await advanceSetup(goalId);
}

/* ── Runs ───────────────────────────────────────────────── */

/** One run: an ordinary task the worker runs with the goal's plan, answers and memory. Scheduled runs book the next one. */
function runGoal(goalId: string, scheduled: boolean) {
  const g = getGoal(goalId);
  if (!g || g.status !== 'running') return;
  const changes = takeChanges(goalId);
  const task = createTask({ userId: g.user_id, prompt: [`Goal run: ${g.title}`, ...changes.map((c) => `Changed: ${c}`)].join('\n'), source: 'goal', deliver: 'sms' });
  run('INSERT INTO goal_links (goal_id, kind, ref_id) VALUES (?,?,?)', goalId, 'run', task.id);
  run('UPDATE goals SET runs = runs + 1, last_run_at = ?, updated_at = ? WHERE id = ?', now(), now(), goalId);
  if (!scheduled) return;
  const every = CADENCE_S[planOf(g).cadence];
  setGoal(goalId, { next_run_at: new Date(Date.now() + every * 1000).toISOString() });
  enqueue('goal.run', { goalId }, { delaySeconds: every });
}

export const goalForTask = (taskId: string) => {
  const l = one<{ goal_id: string }>("SELECT goal_id FROM goal_links WHERE kind = 'run' AND ref_id = ?", taskId);
  return l ? getGoal(l.goal_id) : undefined;
};
export const linkApproval = (goalId: string, approvalId: string) => run('INSERT OR IGNORE INTO goal_links (goal_id, kind, ref_id) VALUES (?,?,?)', goalId, 'approval', approvalId);

/** Approvals from goals still waiting for the user's review call, oldest first. */
export const pendingReviews = (userId: string) => all<{ id: string }>(
  `SELECT a.id FROM approvals a JOIN goal_links l ON l.kind = 'approval' AND l.ref_id = a.id
   WHERE a.user_id = ? AND a.status = 'pending' AND a.expires_at > ? ORDER BY a.created_at`, userId, now()).map((r) => r.id);

/** After a run: remember what was done, send a digest, and book one review call for anything prepared. */
export async function afterGoalRun(goalId: string, taskId: string, r: { spoken: string; notes?: string[] }) {
  const g = getGoal(goalId);
  if (!g) return;
  const memory = [...memoryOf(g), ...(r.notes ?? [])].slice(-200);
  setGoal(goalId, { memory_json: JSON.stringify(memory) });
  const waiting = pendingReviews(g.user_id).length;
  const tail = waiting ? `\n${waiting} ready for your yes. I'll call you in about 10 minutes to go through them (reply LATER to skip today).` : '';
  await messageUser(g.user_id, `kerr, "${g.title}": ${r.spoken}${tail}`.slice(0, 1200), { subject: `Update: ${g.title}` }).catch(() => {});
  if (waiting) enqueue('goal.review', { userId: g.user_id }, { delaySeconds: REVIEW_DELAY_S });
  taskEvent(taskId, 'note', waiting ? `Prepared ${waiting} for review` : 'Nothing needed your approval');
}

/* ── Commands from the user ─────────────────────────────── */

const COMMAND = /^\s*(stop|pause|resume|status|later)\b[\s:,-]*(.*)$/i;

/** STOP / PAUSE / RESUME / STATUS / LATER, optionally followed by part of a goal's title. Returns the reply, or null. */
export function goalCommand(userId: string, text: string): string | null {
  const m = COMMAND.exec(text);
  if (!m) return null;
  const verb = m[1]!.toLowerCase();
  const target = m[2]!.trim().toLowerCase();
  const goals = all<GoalRow>("SELECT * FROM goals WHERE user_id = ? AND status != 'stopped' ORDER BY created_at DESC", userId);
  if (verb === 'later') {
    run("UPDATE jobs SET run_at = ? WHERE kind = 'goal.review' AND done_at IS NULL", new Date(Date.now() + 3 * 3600_000).toISOString());
    return "Okay, I'll call about your goals in about three hours. Nothing is sent until you say yes.";
  }
  if (verb === 'status') {
    if (!goals.length) return 'You have no active goals. Tell me one, like "help me find a new job".';
    return goals.map((g) => `• ${g.title}: ${g.status.replace('_', ' ')}${g.next_run_at && g.status === 'running' ? `, next run ${new Date(g.next_run_at).toLocaleString()}` : ''}`).join('\n');
  }
  const chosen = target ? goals.filter((g) => g.title.toLowerCase().includes(target)) : goals;
  // "Stop by the store for milk" isn't a command: words that match no goal mean it's an ordinary message.
  if (!chosen.length) return target ? null : 'You have no active goals.';
  for (const g of chosen) setGoalStatus(g.id, verb === 'stop' ? 'stopped' : verb === 'pause' ? 'paused' : 'running');
  const names = chosen.map((g) => `"${g.title}"`).join(', ');
  return verb === 'stop' ? `Stopped ${names}. Nothing more will happen for ${chosen.length > 1 ? 'them' : 'it'}.`
    : verb === 'pause' ? `Paused ${names}. Reply RESUME to continue.` : `Resumed ${names}.`;
}

export function setGoalStatus(goalId: string, status: GoalStatus) {
  const g = getGoal(goalId);
  if (!g || g.status === status) return;
  if (status === 'running' && g.status === 'setting_up') return; // setup decides when it starts
  setGoal(goalId, { status, next_run_at: status === 'running' ? now() : null });
  if (planOf(g).watch.length) syncWatches(goalId);
  if (status === 'running') enqueue('goal.run', { goalId });
}

/** Runs now, outside the schedule (dashboard "Run now"). */
export function runGoalNow(goalId: string) { enqueue('goal.run', { goalId, manual: true }); }

/* ── Jobs ───────────────────────────────────────────────── */

export function registerGoalJobs() {
  registerWatchJobs(getGoal, (g) => planOf(g).watch);
  registerJob('goal.run', async ({ goalId, manual }) => {
    const g = getGoal(goalId);
    // A scheduled run fires only when due, so resuming or "run now" never doubles the schedule.
    if (!manual && g?.next_run_at && g.next_run_at > now()) return;
    runGoal(goalId, !manual);
  });
  registerJob('goal.review', async ({ userId }) => {
    if (!pendingReviews(userId).length) return;
    const user = getUser(userId);
    if (!user?.phone_verified_at || user.sms_only) {
      await messageUser(userId, 'kerr: items from your goals are waiting for your yes. Open the dashboard to review them, or reply CALL ME.').catch(() => {});
      return;
    }
    await placeCall({ userId, purpose: 'review' });
  });
}

export const appsLabel = (plan: GoalPlan) => plan.apps.map(appName).join(', ');
