import type { TaskStatus } from '@pah/core';
import { newId, now, one, run } from '../db/index.ts';
import { bus } from '../events.ts';
import { enqueue } from '../jobs/queue.ts';

export interface TaskRow { id: string; user_id: string; agent_id: string | null; source: string; prompt: string; deliver: 'call' | 'sms' | 'email'; status: TaskStatus; result_json: string | null; created_at: string; updated_at: string }

export const getTask = (id: string) => one<TaskRow>('SELECT * FROM tasks WHERE id = ?', id);

export function createTask(t: { userId: string; prompt: string; source: string; deliver?: 'call' | 'sms' | 'email'; agentId?: string }) {
  const id = newId('tsk');
  run('INSERT INTO tasks (id, user_id, agent_id, source, prompt, deliver) VALUES (?,?,?,?,?,?)', id, t.userId, t.agentId ?? null, t.source, t.prompt, t.deliver ?? 'call');
  taskEvent(id, 'note', `Task received by ${t.source}`);
  enqueue('task.run', { taskId: id }, { maxAttempts: 2 });
  bus.emit({ type: 'task.updated', taskId: id, status: 'queued' });
  return getTask(id)!;
}

export function setTaskStatus(id: string, status: TaskStatus, result?: unknown) {
  run('UPDATE tasks SET status = ?, result_json = COALESCE(?, result_json), updated_at = ? WHERE id = ?', status, result === undefined ? null : JSON.stringify(result), now(), id);
  bus.emit({ type: 'task.updated', taskId: id, status });
}

export function taskEvent(taskId: string, kind: 'note' | 'tool' | 'error' | 'result', message: string, data?: unknown) {
  run('INSERT INTO task_events (task_id, kind, message, data_json) VALUES (?,?,?,?)', taskId, kind, message, data === undefined ? null : JSON.stringify(data));
  bus.emit({ type: 'task.event', taskId, kind, message });
}
