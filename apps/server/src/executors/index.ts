import type { Action } from '@pah/core';
import { effectiveAction, getApproval, setStatus } from '../approvals/engine.ts';
import { getTask, settleTask, taskEvent } from '../agent/tasks.ts';
import { getUser } from '../core/users.ts';
import { verifyReceipt } from '../core/receipts.ts';
import { all, audit, run, runForGood } from '../db/index.ts';
import { enqueue, enqueueOnce } from '../jobs/queue.ts';
import { tell } from '../orchestrator/outbox.ts';
import { plainError, resultLine } from '../orchestrator/summary.ts';
import { describeAction } from '../voice/speech.ts';
import { appName } from '../integrations/apps.ts';
import { startCheckIn } from '../goals/checkins.ts';
import { expectReply } from '../goals/replies.ts';
import { sendEmailAsUser } from './email.ts';
import { runApprovedTool } from './apps.ts';
import { submitForm } from '../forms/index.ts';
import { callBusiness, finishBusinessCall } from '../voice/business.ts';
import { placeOrder } from '../stores/index.ts';

interface By { userId: string; taskId: string | null; approvalId: string }
type Run = Record<string, unknown>;
/** How each kind of approved action is carried out. Kinds without an entry are done by the agent that asked, which verifies the receipt (docs/04 §Receipts). */
const RUN: { [K in Action['type']]?: (action: Extract<Action, { type: K }>, by: By) => Promise<Run> } = {
  send_email: (action, by) => sendEmailAsUser(by, action),
  tool_call: (action, by) => runApprovedTool(by.userId, action),
  submit_form: (action, by) => submitForm(by.userId, action.payload),
  // The call runs on; its result is reported when it ends (voice/business.ts).
  phone_call: (action, by) => callBusiness(by.userId, by.approvalId, action.payload),
  order: (action, by) => placeOrder(by.userId, action.payload),
  // Books the calls. Each one is checked against this yes again (goals/checkins.ts).
  check_in_calls: (action, by) => startCheckIn(by.userId, by.approvalId, action.payload),
};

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

  const claimed = runForGood("UPDATE approvals SET execution_json = '{\"status\":\"running\"}' WHERE id = ? AND execution_json IS NULL", approvalId);
  if (Number(claimed.changes) !== 1) return null;

  const action = effectiveAction(a);
  const user = getUser(a.user_id)!;
  let execution: Record<string, unknown>;
  try {
    const how = RUN[action.type] as ((a: Action, by: By) => Promise<Run>) | undefined;
    execution = how ? await how(action, { userId: user.id, taskId: a.task_id, approvalId }) : { status: 'returned_to_agent' };
  } catch (e) {
    execution = { status: 'failed', error: (e as Error).message.slice(0, 500) };
  }

  run('UPDATE approvals SET execution_json = ? WHERE id = ?', JSON.stringify(execution), approvalId);
  audit({ userId: a.user_id, approvalId, actionHash: a.action_hash, event: execution.status === 'failed' ? 'action.failed' : 'action.executed', actor: 'system', detail: { status: execution.status, error: execution.error ?? null } });

  if (execution.status === 'calling') return execution;
  return reportResult(approvalId, execution, typeof execution.said === 'string' ? execution.said : undefined);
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
    const own = action.type === 'submit_form' || action.type === 'phone_call' || action.type === 'check_in_calls' || action.type === 'order' || /nothing was sent$/.test(String(execution.error));
    const why = own ? String(execution.error) : plainError(execution.error, app);
    const outcome = said ? `${ran && execution.status !== 'unconfirmed' ? '✓' : execution.status === 'unconfirmed' || execution.talked ? '•' : '✗'} ${said}`
      : execution.status === 'unconfirmed' ? `• ${await resultLine(action)} ${action.type === 'order' ? 'The store' : 'The site'} didn't confirm it, so it's worth checking.`
      : ran ? `✓ ${await resultLine(action)}${action.type === 'send_email' && execution.status === 'sent' ? await expectReply(a.user_id, a.task_id, action.payload).catch(() => '') : ''}` : execution.status === 'failed' ? `✗ ${await resultLine(action, why)}` : 'Approved.';
    if (ran || execution.status === 'failed') tell(a.user_id, outcome);
    if (a.task_id) {
      const spoken = outcome.replace(/^[✓✗•] /, '');
      taskEvent(a.task_id, execution.status === 'failed' ? 'error' : 'result', spoken, execution);
      // A task waiting for this carries on or is over; a goal run keeps its own result.
      if (getTask(a.task_id)?.status === 'waiting_approval') settleTask(a.task_id, { spoken, execution });
    }
  }
  if (a.callback_url) enqueue('approval.webhook', { approvalId }, { maxAttempts: 8 });
  return execution;
}

/**
 * Run once at start-up, before any work. If the server stopped in the middle of an approved action, nobody knows
 * whether it went through. It is never done again; the person is told to check, instead of hearing nothing.
 */
export async function recoverInterrupted(): Promise<number> {
  const rows = all<{ id: string; user_id: string; tier: string; status: string }>(
    `SELECT id, user_id, tier, json_extract(execution_json, '$.status') status FROM approvals
      WHERE status IN ('approved','edited') AND json_extract(execution_json, '$.status') IN ('running','reporting')`);
  for (const a of rows) {
    const execution = a.tier === 'low' ? { status: 'failed', error: 'interrupted by a restart' } : { status: 'unconfirmed', error: 'interrupted by a restart' };
    run('UPDATE approvals SET execution_json = ? WHERE id = ?', JSON.stringify(execution), a.id);
    audit({ userId: a.user_id, approvalId: a.id, event: 'action.interrupted', actor: 'system', detail: { status: a.status } });
    await reportResult(a.id, execution, `I was restarted in the middle of this, so I can't tell if it went through: ${describeAction(effectiveAction(getApproval(a.id)!))}. Please check before you ask me again.`);
  }
  // Calls to a business that ended while the server was away: report from what was said.
  const quiet = new Date(Date.now() - 10 * 60_000).toISOString();
  for (const c of all<{ id: string }>(`SELECT c.id FROM calls c JOIN approvals a ON a.id = c.approval_id
      WHERE c.purpose = 'business' AND c.updated_at < ? AND json_extract(a.execution_json, '$.status') = 'calling'`, quiet)) await finishBusinessCall(c.id);
  // No call about an approval can still be going on, so those wait for a yes again.
  for (const a of all<{ id: string; user_id: string }>("SELECT id, user_id FROM approvals WHERE status = 'calling'")) {
    setStatus(a.id, 'pending');
    enqueueOnce('reach.ask', { userId: a.user_id });
  }
  return rows.length;
}
