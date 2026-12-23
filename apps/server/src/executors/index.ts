import { effectiveAction, getApproval } from '../approvals/engine.ts';
import { getTask, setTaskStatus, taskEvent } from '../agent/tasks.ts';
import { getUser } from '../core/users.ts';
import { verifyReceipt } from '../core/receipts.ts';
import { audit, run } from '../db/index.ts';
import { enqueue } from '../jobs/queue.ts';
import { tell } from '../orchestrator/outbox.ts';
import { plainError, resultLine } from '../orchestrator/summary.ts';
import { appName } from '../integrations/apps.ts';
import { sendEmailAsUser } from './email.ts';
import { runApprovedTool } from './apps.ts';
import { submitForm } from '../forms/index.ts';
import { callBusiness } from '../voice/business.ts';

/**
 * Runs an approved action at most once.
 * 1. Re-verifies the signed receipt against the exact action hash (defence in depth).
 * 2. Claims the row atomically, so queue retries or a second worker can never run it twice.
 * 3. Never retries a failed side effect automatically: a half-done send is reported, not repeated.
 */
export async function executeApproval(approvalId: string, actionHash: string) {
  const a = getApproval(approvalId);
  if (!a || !['approved', 'edited'].includes(a.status) || a.execution_json) return a?.execution_json ? JSON.parse(a.execution_json) : null;
  if (a.action_hash !== actionHash || !a.receipt) throw new Error('hash mismatch; refusing to execute');
  await verifyReceipt(a.receipt, a.action_hash);

  const claimed = run("UPDATE approvals SET execution_json = '{\"status\":\"running\"}' WHERE id = ? AND execution_json IS NULL", approvalId);
  if (Number(claimed.changes) !== 1) return null;

  const action = effectiveAction(a);
  const user = getUser(a.user_id)!;
  let execution: Record<string, unknown>;
  try {
    if (action.type === 'send_email') {
      execution = await sendEmailAsUser({ userId: user.id, taskId: a.task_id, approvalId }, action);
    } else if (action.type === 'tool_call') {
      execution = await runApprovedTool(user.id, action);
    } else if (action.type === 'submit_form') {
      execution = await submitForm(user.id, action.payload);
    } else if (action.type === 'phone_call') {
      // The call runs on; its result is reported when it ends (voice/business.ts).
      execution = await callBusiness(user.id, a.id, action.payload);
    } else {
      // Other action types are executed by the requesting agent, which verifies the receipt (docs/04 §Receipts).
      execution = { status: 'returned_to_agent' };
    }
  } catch (e) {
    execution = { status: 'failed', error: (e as Error).message.slice(0, 500) };
  }

  run('UPDATE approvals SET execution_json = ? WHERE id = ?', JSON.stringify(execution), approvalId);
  audit({ userId: a.user_id, approvalId, actionHash: a.action_hash, event: execution.status === 'failed' ? 'action.failed' : 'action.executed', actor: 'system', detail: { status: execution.status, error: execution.error ?? null } });

  if (execution.status === 'calling') return execution;
  return reportResult(approvalId, execution);
}

/** Tells the user, the task and the agent how an approved action went. */
export async function reportResult(approvalId: string, execution: Record<string, unknown>, said?: string) {
  const a = getApproval(approvalId)!;
  const action = effectiveAction(a);
  const ran = ['sent', 'succeeded', 'unconfirmed'].includes(String(execution.status));
  // Low-risk reads are steps inside a task, not news.
  if (a.tier !== 'low') {
    const app = action.type === 'tool_call' ? appName(action.payload.toolkit) : 'your email app';
    // Forms, files and calls explain their own failures in plain words; errors from apps are translated.
    const own = action.type === 'submit_form' || action.type === 'phone_call' || /nothing was sent$/.test(String(execution.error));
    const why = own ? String(execution.error) : plainError(execution.error, app);
    const outcome = said ? `${ran ? '✓' : '✗'} ${said}`
      : execution.status === 'unconfirmed' ? `• ${await resultLine(action)} The site didn't confirm it, so it's worth checking.`
      : ran ? `✓ ${await resultLine(action)}` : execution.status === 'failed' ? `✗ ${await resultLine(action, why)}` : 'Approved.';
    if (ran || execution.status === 'failed') tell(a.user_id, outcome);
    if (a.task_id) {
      const spoken = outcome.replace(/^[✓✗•] /, '');
      // A task that was waiting for this is now over; a goal run keeps its own result.
      if (getTask(a.task_id)?.status === 'waiting_approval') setTaskStatus(a.task_id, execution.status === 'failed' ? 'failed' : 'done', { spoken, execution });
      taskEvent(a.task_id, execution.status === 'failed' ? 'error' : 'result', spoken, execution);
    }
  }
  if (a.callback_url) enqueue('approval.webhook', { approvalId }, { maxAttempts: 8 });
  return execution;
}
