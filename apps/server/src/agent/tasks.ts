import type { TaskStatus } from '@pah/core';
import { all, newId, now, one, run } from '../db/index.ts';
import { checkTasks } from '../core/limits.ts';
import { bus } from '../events.ts';
import { enqueue } from '../jobs/queue.ts';
import { anyDone, openApprovals, readState, saveState } from './state.ts';

export interface TaskRow { id: string; user_id: string; agent_id: string | null; source: string; prompt: string; deliver: 'call' | 'sms' | 'email'; status: TaskStatus; result_json: string | null; created_at: string; updated_at: string }

export const getTask = (id: string) => one<TaskRow>('SELECT * FROM tasks WHERE id = ?', id);

export function createTask(t: { userId: string; prompt: string; source: string; deliver?: 'call' | 'sms' | 'email'; agentId?: string; /** Asked on a call that is waiting for the answer. */ quick?: boolean }) {
  if (t.source !== 'goal') checkTasks(t.userId);
  const id = newId('tsk');
  run('INSERT INTO tasks (id, user_id, agent_id, source, prompt, deliver) VALUES (?,?,?,?,?,?)', id, t.userId, t.agentId ?? null, t.source, t.prompt, t.deliver ?? 'sms');
  taskEvent(id, 'note', t.source === 'goal' ? 'Started' : t.source === 'agent' ? 'Your agent asked for this' : 'Got your request');
  enqueue('task.run', { taskId: id, ...(t.quick ? { quick: true } : {}) }, { maxAttempts: 2 });
  bus.emit({ type: 'task.updated', taskId: id, status: 'queued' });
  return getTask(id)!;
}

/** Records something Agent-O-Phone did by itself, already finished (a reminder), so it shows up with the rest. */
export function logDone(t: { userId: string; prompt: string; spoken: string }): string {
  const id = newId('tsk');
  run("INSERT INTO tasks (id, user_id, source, prompt, status, result_json) VALUES (?,?,'goal',?,'done',?)", id, t.userId, t.prompt, JSON.stringify({ spoken: t.spoken }));
  taskEvent(id, 'result', t.spoken);
  return id;
}

/** One run that isn't done by the worker, such as a call to someone: it shows as going on until `setTaskStatus` ends it. */
export function openRun(t: { userId: string; prompt: string; step: string }): string {
  const id = newId('tsk');
  run("INSERT INTO tasks (id, user_id, source, prompt, status) VALUES (?,?,'goal',?,'running')", id, t.userId, t.prompt);
  taskEvent(id, 'tool', t.step);
  bus.emit({ type: 'task.updated', taskId: id, status: 'running' });
  return id;
}

/** Puts a paused task back to work from where it stopped. */
export function continueTask(id: string) {
  setTaskStatus(id, 'queued');
  enqueue('task.run', { taskId: id }, { maxAttempts: 2 });
}

/**
 * One of the things a task waited for was decided or done. When nothing is open any more, the task carries on if it
 * had more to do and something really happened; otherwise it's over.
 */
export function settleTask(id: string, last?: { spoken: string; execution?: unknown }) {
  if (getTask(id)?.status !== 'waiting_approval' || openApprovals(id).length) return;
  const s = readState(id);
  const ids = s?.waitingFor ?? all<{ id: string }>("SELECT id FROM approvals WHERE task_id = ? AND tier != 'low'", id).map((a) => a.id);
  const done = anyDone(ids);
  if (done && s?.then) return continueTask(id);
  saveState(id, null);
  const failed = (last?.execution as { status?: string } | undefined)?.status === 'failed';
  setTaskStatus(id, done ? 'done' : failed ? 'failed' : 'cancelled', last);
}

const ANSWER_WITHIN_MS = 24 * 3600_000;

/** Pauses a task on a question for the user; their next message answers it (goals/inbound.ts). */
export function askAboutTask(id: string, question: string) {
  setTaskStatus(id, 'waiting_answer', { spoken: question });
  taskEvent(id, 'note', `Asked you: ${question}`);
}

/** The newest task waiting for an answer, unless it was asked over a day ago. */
export function openQuestion(userId: string): { id: string; question: string; updated_at: string } | undefined {
  const t = one<TaskRow>("SELECT * FROM tasks WHERE user_id = ? AND status = 'waiting_answer' AND updated_at > ? ORDER BY updated_at DESC LIMIT 1", userId, new Date(Date.now() - ANSWER_WITHIN_MS).toISOString());
  return t && { id: t.id, question: (JSON.parse(t.result_json ?? '{}') as { spoken?: string }).spoken ?? '', updated_at: t.updated_at };
}

export const ASKED = '\n\nYou asked: ';

/** A call that ended in the middle of a sentence: the answer is the rest of it, so the request is read as one. */
export const CUT_OFF = 'We got cut off.';

/** Continues a task with the user's answer. */
export function answerTask(id: string, answer: string) {
  const t = getTask(id)!;
  const q = (JSON.parse(t.result_json ?? '{}') as { spoken?: string }).spoken ?? '';
  run('UPDATE tasks SET prompt = ? WHERE id = ?', q.startsWith(CUT_OFF) ? `${t.prompt} ${answer}` : `${t.prompt}${ASKED}${q}\nThe user answered: ${answer}`, id);
  taskEvent(id, 'note', 'You answered');
  continueTask(id);
}

export function setTaskStatus(id: string, status: TaskStatus, result?: unknown) {
  run('UPDATE tasks SET status = ?, result_json = COALESCE(?, result_json), updated_at = ? WHERE id = ?', status, result === undefined ? null : JSON.stringify(result), now(), id);
  bus.emit({ type: 'task.updated', taskId: id, status });
}

export function taskEvent(taskId: string, kind: 'note' | 'tool' | 'error' | 'result', message: string, data?: unknown) {
  run('INSERT INTO task_events (task_id, kind, message, data_json) VALUES (?,?,?,?)', taskId, kind, message, data === undefined ? null : JSON.stringify(data));
  bus.emit({ type: 'task.event', taskId, kind, message });
}
