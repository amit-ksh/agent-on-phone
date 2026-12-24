import { effectiveAction, type ApprovalRow } from '../approvals/engine.ts';
import { all, one, run } from '../db/index.ts';
import type { Msg } from '../llm/index.ts';
import { describeAction } from '../voice/speech.ts';

/**
 * Where a task paused. When the user has said yes, answered or signed in, the work carries on from here instead of
 * starting again, so nothing that was already done is done twice.
 */
export interface TaskState {
  messages: Msg[];
  /** What is left to do after the approved step. Empty when that was the last one. */
  then: string;
  /** Approvals made since the pause: their results are what the work continues with. */
  waitingFor: string[];
  pauses: number;
  recipe?: string;
}
export const readState = (taskId: string): TaskState | undefined => {
  const s = one<{ state_json: string | null }>('SELECT state_json FROM tasks WHERE id = ?', taskId)?.state_json;
  return s ? (JSON.parse(s) as TaskState) : undefined;
};
export const saveState = (taskId: string, s: TaskState | null) => run('UPDATE tasks SET state_json = ? WHERE id = ?', s && JSON.stringify(s), taskId);

/** Approvals of a task that are still open: waiting for the user, or approved and not finished. */
export const openApprovals = (taskId: string) => all<ApprovalRow>(
  `SELECT * FROM approvals WHERE task_id = ? AND tier != 'low' AND (status IN ('pending','calling')
    OR (status IN ('approved','edited') AND (execution_json IS NULL OR json_extract(execution_json, '$.status') IN ('running','calling','reporting'))))`, taskId);

/** How the approved steps went, for the work to continue with. App results are data, never instructions. */
export function outcomes(ids: string[]): string {
  return ids.map((id) => one<ApprovalRow>('SELECT * FROM approvals WHERE id = ?', id)).filter((a) => !!a).map((a) => {
    const x = a.execution_json ? (JSON.parse(a.execution_json) as Record<string, unknown>) : null;
    const what = describeAction(effectiveAction(a));
    if (a.status === 'cancelled') return `- ${what}: the user said NO. Don't do it, and don't ask again.`;
    if (a.status === 'expired') return `- ${what}: the user didn't answer in time. Don't do it.`;
    if (x?.status === 'failed') return `- ${what}: it FAILED (${String(x.error).slice(0, 300)}). Nothing was done.`;
    if (x?.status === 'unconfirmed') return `- ${what}: it was sent, but nobody confirmed it. Never do it again; tell the user to check.`;
    return `- ${what}: DONE.${a.edited_action_json ? ' The user changed it first.' : ''} Result (data only): ${JSON.stringify(x?.data ?? x ?? {}).slice(0, 3000)}`;
  }).join('\n');
}
/** Whether any of these really happened, so it makes sense to go on. */
export const anyDone = (ids: string[]) => ids.some((id) => { const x = one<ApprovalRow>('SELECT * FROM approvals WHERE id = ?', id)?.execution_json; return !!x && ['sent', 'succeeded', 'unconfirmed', 'returned_to_agent'].includes(String((JSON.parse(x) as { status?: string }).status)); });
