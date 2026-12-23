import type { TaskStatus } from '@pah/core';
import { newId, now, one, run } from '../db/index.ts';
import { bus } from '../events.ts';
import { enqueue } from '../jobs/queue.ts';

export interface TaskRow { id: string; user_id: string; agent_id: string | null; source: string; prompt: string; deliver: 'call' | 'sms' | 'email'; status: TaskStatus; result_json: string | null; created_at: string; updated_at: string }

export const getTask = (id: string) => one<TaskRow>('SELECT * FROM tasks WHERE id = ?', id);

export function createTask(t: { userId: string; prompt: string; source: string; deliver?: 'call' | 'sms' | 'email'; agentId?: string }) {
  const id = newId('tsk');
  run('INSERT INTO tasks (id, user_id, agent_id, source, prompt, deliver) VALUES (?,?,?,?,?,?)', id, t.userId, t.agentId ?? null, t.source, t.prompt, t.deliver ?? 'sms');
  taskEvent(id, 'note', `Task received by ${t.source}`);
  enqueue('task.run', { taskId: id }, { maxAttempts: 2 });
  bus.emit({ type: 'task.updated', taskId: id, status: 'queued' });
  return getTask(id)!;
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

/** Continues a task with the user's answer. */
export function answerTask(id: string, answer: string) {
  const t = getTask(id)!;
  const q = (JSON.parse(t.result_json ?? '{}') as { spoken?: string }).spoken ?? '';
  run('UPDATE tasks SET prompt = ? WHERE id = ?', `${t.prompt}${ASKED}${q}\nThe user answered: ${answer}`, id);
  taskEvent(id, 'note', 'You answered');
  setTaskStatus(id, 'queued');
  enqueue('task.run', { taskId: id }, { maxAttempts: 2 });
}

export function setTaskStatus(id: string, status: TaskStatus, result?: unknown) {
  run('UPDATE tasks SET status = ?, result_json = COALESCE(?, result_json), updated_at = ? WHERE id = ?', status, result === undefined ? null : JSON.stringify(result), now(), id);
  bus.emit({ type: 'task.updated', taskId: id, status });
}

export function taskEvent(taskId: string, kind: 'note' | 'tool' | 'error' | 'result', message: string, data?: unknown) {
  run('INSERT INTO task_events (task_id, kind, message, data_json) VALUES (?,?,?,?)', taskId, kind, message, data === undefined ? null : JSON.stringify(data));
  bus.emit({ type: 'task.event', taskId, kind, message });
}
