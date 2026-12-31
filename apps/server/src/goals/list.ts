import type { TaskStatus } from '@pah/core';
import { shownApproval } from '../approvals/dashboard.ts';
import { cancelApproval, getApproval } from '../approvals/engine.ts';
import { setTaskStatus, taskEvent } from '../agent/tasks.ts';
import { openApprovals, saveState } from '../agent/state.ts';
import { sayTimes, zoneLabel } from '../core/checkin.ts';
import { DEFAULT_TIME, sayTime, sayWhen, zoneOf } from '../core/clock.ts';
import { ApiError } from '../core/errors.ts';
import { getUser } from '../core/users.ts';
import { all, one } from '../db/index.ts';
import { findRecipe } from '../recipes/index.ts';
import { answersOf, changeGoal, memoryOf, planOf, runGoalNow, setGoalStatus, type GoalRow } from './index.ts';

/**
 * Everything Agent-O-Phone does for the user, as one list. A one-off request is a job with a single run (`tasks`); one that
 * runs later or again is a job with a plan (`goals`) whose runs are tasks. The dashboard doesn't need to know.
 */
export type JobGroup = 'waiting' | 'working' | 'scheduled' | 'done';
export interface JobView {
  id: string; title: string; request: string; group: JobGroup; status: string; repeats: boolean; when: string | null; next: string | null; next_at: string | null;
  news: string | null; /** What it is doing at this moment. */ doing: string | null; waiting: number; source: string | null; runs: number; at: string; actions: string[];
}
interface TaskLine { id: string; prompt: string; status: TaskStatus; source: string; result_json: string | null; created_at: string; updated_at: string }

const spokenIn = (json: string | null) => (json ? (JSON.parse(json) as { spoken?: string }).spoken ?? null : null);
const firstLine = (prompt: string) => { const s = prompt.split('\n\nYou asked: ')[0]!.split('\n\n[Attached ')[0]!.trim().split('\n')[0]!; return s.length > 110 ? `${s.slice(0, 108).replace(/\s+\S*$/, '')}…` : s; };
const lastRun = (goalId: string) => one<TaskLine>("SELECT t.* FROM tasks t JOIN goal_links l ON l.kind = 'run' AND l.ref_id = t.id WHERE l.goal_id = ? ORDER BY t.created_at DESC, t.rowid DESC LIMIT 1", goalId);
const goalWaiting = (goalId: string) => one<{ n: number }>("SELECT COUNT(*) n FROM approvals a JOIN goal_links l ON l.kind = 'approval' AND l.ref_id = a.id WHERE l.goal_id = ? AND a.status IN ('pending','calling')", goalId)!.n;

/** The latest step of work that is going on, in words written for the user. */
export const doingNow = (taskId: string) => one<{ message: string }>("SELECT message FROM task_events WHERE task_id = ? AND kind = 'tool' ORDER BY id DESC LIMIT 1", taskId)?.message ?? null;
/** One-time tasks being worked on now, for someone who asks how it's going (STATUS). */
export const workingOn = (userId: string) => all<TaskLine>("SELECT * FROM tasks WHERE user_id = ? AND source != 'goal' AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 5", userId).map((t) => ({ title: firstLine(t.prompt), doing: doingNow(t.id) }));

const TASK_GROUP: Record<TaskStatus, JobGroup> = { queued: 'working', running: 'working', waiting_approval: 'waiting', waiting_connection: 'waiting', waiting_answer: 'waiting', done: 'done', failed: 'done', cancelled: 'done' };
const TASK_LABEL: Record<TaskStatus, string> = { queued: 'Working', running: 'Working', waiting_approval: 'Needs your yes', waiting_connection: 'Needs an app', waiting_answer: 'Has a question', done: 'Done', failed: "Didn't work", cancelled: 'Stopped' };

function taskView(t: TaskLine): JobView {
  const waiting = t.status === 'waiting_approval' ? openApprovals(t.id).filter((a) => ['pending', 'calling'].includes(a.status)).length : 0;
  // Already said yes to everything: Agent-O-Phone is doing it now.
  const doing = t.status === 'waiting_approval' && !waiting;
  return {
    id: t.id, title: firstLine(t.prompt), request: t.prompt.split('\n\n[Attached ')[0]!, group: doing ? 'working' : TASK_GROUP[t.status], status: doing ? 'Working' : TASK_LABEL[t.status], repeats: false, when: null, next: null, next_at: null,
    news: t.status === 'waiting_connection' ? 'Sign in with the link I sent you, and I carry on.' : t.status === 'waiting_approval' ? null : spokenIn(t.result_json),
    doing: ['queued', 'running'].includes(t.status) ? doingNow(t.id) : null, waiting, source: t.source, runs: 1, at: t.updated_at, actions: TASK_GROUP[t.status] === 'done' ? [] : ['stop'],
  };
}

function goalView(g: GoalRow, zone: string): JobView {
  const plan = planOf(g), answers = answersOf(g), last = lastRun(g.id), waiting = goalWaiting(g.id);
  const over = g.status === 'stopped' || g.status === 'done';
  const missing = plan.needs.filter((n) => !answers[n.key]).length;
  const busy = !!last && ['queued', 'running'].includes(last.status);
  const group: JobGroup = waiting && !over ? 'waiting' : g.status === 'setting_up' ? 'waiting' : over ? 'done' : busy ? 'working' : 'scheduled';
  return {
    id: g.id, title: g.title, request: g.request, group,
    status: waiting && !over ? 'Needs your yes' : { setting_up: missing ? 'Has a question' : 'Needs an app', running: busy ? 'Working' : 'Scheduled', paused: 'Paused', stopped: 'Stopped', done: 'Done' }[g.status],
    repeats: plan.when?.type !== 'once', when: plan.check_in && plan.when?.type === 'every' ? sayTimes({ at: plan.when.at ?? [DEFAULT_TIME], days: plan.when.days, zone_name: plan.check_in.zone ? zoneLabel(plan.check_in.zone, zone) : undefined }) : plan.when ? sayWhen(plan.when, zone) : `every ${{ hourly: 'hour', daily: 'day', weekly: 'week' }[plan.cadence]}`,
    next: g.status === 'running' && g.next_run_at ? sayTime(g.next_run_at, zone) : null, next_at: g.status === 'running' ? g.next_run_at : null,
    news: g.status === 'setting_up' && missing ? `Needs ${missing} ${missing === 1 ? 'answer' : 'answers'} from you on WhatsApp.` : plan.check_in && !last && !over ? (plan.check_in.approved ? `On the first call ${plan.check_in.name} presses 1 to agree.` : 'I ring you for one yes that covers all of these calls.') : plan.say && !last ? plan.say : (last && spokenIn(last.result_json)) ?? memoryOf(g).at(-1) ?? null,
    doing: busy ? doingNow(last.id) : null, waiting, source: null, runs: g.runs, at: g.last_run_at ?? g.created_at,
    actions: over ? [] : [...(g.status === 'running' && !plan.say && !plan.check_in ? ['run'] : []), ...(g.status === 'running' ? ['pause'] : []), ...(g.status === 'paused' ? ['resume'] : []), 'change', 'stop'],
  };
}

const ORDER: JobGroup[] = ['waiting', 'working', 'scheduled', 'done'];
export function listJobs(userId: string, limit = 60): JobView[] {
  const zone = zoneOf(getUser(userId)!);
  // Runs of a job, and requests that became one, are shown inside that job.
  const tasks = all<TaskLine>(`SELECT * FROM tasks t WHERE user_id = ? AND source != 'goal' AND json_extract(COALESCE(result_json, '{}'), '$.goal_id') IS NULL
    AND NOT EXISTS (SELECT 1 FROM goal_links l WHERE l.kind = 'run' AND l.ref_id = t.id) ORDER BY created_at DESC LIMIT ?`, userId, limit).map(taskView);
  const goals = all<GoalRow>('SELECT * FROM goals WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', userId).map((g) => goalView(g, zone));
  return [...tasks, ...goals].sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || b.at.localeCompare(a.at));
}

const mine = (userId: string, id: string) => ({
  goal: one<GoalRow>('SELECT * FROM goals WHERE id = ? AND user_id = ?', id, userId),
  task: one<TaskLine>('SELECT * FROM tasks WHERE id = ? AND user_id = ?', id, userId),
});
const gone = () => new ApiError(404, 'not_found', 'That job no longer exists.');
export const stepsOf = (taskId: string) => all<{ message: string }>("SELECT message FROM task_events WHERE task_id = ? AND kind IN ('tool','note') ORDER BY id", taskId).map((e) => e.message);

/** One job with everything about it: what it does, what it asked for, what it did and what waits for a yes. */
export async function jobDetail(userId: string, id: string) {
  const { goal, task } = mine(userId, id);
  const user = getUser(userId)!;
  const view = (ids: string[]) => Promise.all(ids.map((x) => getApproval(x)).filter((a) => !!a && a.tier !== 'low').map((a) => shownApproval(a!, user.assistant_name)));
  if (task) {
    const r = task.result_json ? (JSON.parse(task.result_json) as { spoken?: string; details?: string }) : {};
    return {
      ...taskView(task), does: null, stop_when: null, answers: [], notes: [], uses: [], watching: [], recipe: null,
      steps: stepsOf(id), details: r.details?.trim() || null, runs_list: [],
      approvals: await view(all<{ id: string }>("SELECT id FROM approvals WHERE task_id = ? ORDER BY created_at DESC", id).map((a) => a.id)),
    };
  }
  if (!goal) throw gone();
  const plan = planOf(goal), answers = answersOf(goal);
  const last = lastRun(goal.id), busy = !!last && ['queued', 'running'].includes(last.status);
  const linked = (kind: 'run' | 'approval', limit: number) => all<{ ref_id: string }>('SELECT ref_id FROM goal_links WHERE goal_id = ? AND kind = ? ORDER BY created_at DESC, rowid DESC LIMIT ?', goal.id, kind, limit).map((l) => l.ref_id);
  return {
    ...goalView(goal, zoneOf(user)), does: plan.say ?? plan.each_run, stop_when: plan.stop_when ?? null, notes: memoryOf(goal).slice(-50).reverse(), uses: plan.apps, watching: plan.watch.map((w) => w.url ?? w.search!),
    recipe: findRecipe(userId, plan.recipe)?.title ?? null, steps: busy ? stepsOf(last.id) : [], details: null,
    answers: plan.needs.map((n) => ({ question: n.question, answer: answers[n.key]?.replace(/^\[([^\]\n]+)\]\n[\s\S]*$/, 'File: $1').slice(0, 400) ?? null })),
    approvals: await view(linked('approval', 30)),
    runs_list: linked('run', 20).map((x) => one<TaskLine>('SELECT * FROM tasks WHERE id = ?', x)).filter((t) => !!t).map((t) => ({ id: t!.id, status: t!.status, at: t!.created_at, result: spokenIn(t!.result_json) })),
  };
}

/** Pause, resume, stop, run now or change. Stopping never undoes what was done, and a stopped job asks for nothing more. */
export async function jobAction(userId: string, id: string, action: string, text = ''): Promise<{ said?: string }> {
  const { goal, task } = mine(userId, id);
  if (task) {
    if (action !== 'stop') throw new ApiError(400, 'bad_action', "That doesn't work for a one-time job.");
    if (!['queued', 'running', 'waiting_approval', 'waiting_connection', 'waiting_answer'].includes(task.status)) throw new ApiError(409, 'over', 'This job is already over.');
    if (openApprovals(id).some((a) => a.status === 'calling')) throw new ApiError(409, 'on_call', "You're on a call about this. Answer there, or hang up first.");
    setTaskStatus(id, 'cancelled', { spoken: 'You stopped this.' });
    saveState(id, null);
    for (const a of openApprovals(id)) if (a.status === 'pending') cancelApproval(a.id, ['dashboard']);
    taskEvent(id, 'note', 'You stopped this');
    return {};
  }
  if (!goal) throw gone();
  if (['stopped', 'done'].includes(goal.status)) throw new ApiError(409, 'over', 'This job is already over.');
  if (action === 'change') {
    if (text.trim().length < 3) throw new ApiError(400, 'no_text', 'Say what should change.');
    const said = await changeGoal(id, text.trim());
    if (!said) throw new ApiError(422, 'not_changed', "I couldn't make that change. Try saying it another way.");
    return { said };
  }
  if (action === 'run' && planOf(goal).check_in) throw new ApiError(400, 'bad_action', 'I only phone people at the times you said yes to.');
  if (action === 'run') { if (goal.status !== 'running') throw new ApiError(409, 'not_running', 'Only a job that is on can run now.'); runGoalNow(id); }
  else if (action === 'pause' || action === 'resume' || action === 'stop') setGoalStatus(id, action === 'pause' ? 'paused' : action === 'stop' ? 'stopped' : 'running');
  else throw new ApiError(400, 'bad_action', 'Unknown action.');
  return {};
}
