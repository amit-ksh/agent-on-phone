import { approvalView, expireIfDue, getApproval, setStatus, signWebhook } from '../approvals/engine.ts';
import { getTask, setTaskStatus, taskEvent } from '../agent/tasks.ts';
import { runTask } from '../agent/worker.ts';
import { getUser } from '../core/users.ts';
import { executeApproval } from '../executors/index.ts';
import { placeCall } from '../voice/calls.ts';
import { emailUser, messageUser } from '../notify/index.ts';
import { config } from '../config.ts';
import { enqueue, registerJob } from './queue.ts';

const RETRY_DELAYS = [120, 600]; // seconds between call attempts; then SMS fallback

async function deliverResult(userId: string, taskId: string, deliver: string, spoken: string, details: string) {
  const user = getUser(userId)!;
  const used: string[] = [];
  // Delivery problems never undo finished work: no phone or a failed call falls back to messages and email.
  if (deliver === 'call' && !user.sms_only && user.phone_verified_at) {
    await placeCall({ userId, purpose: 'report', taskId }).then(() => used.push('call'), (e) => taskEvent(taskId, 'note', `Couldn't call you: ${(e as Error).message}`));
  }
  const message = await messageUser(userId, `kerr: ${spoken}`.slice(0, 600), { subject: 'Your task is done' }).catch(() => 'none' as const);
  if (message !== 'none') used.push(message);
  // The full report goes to the user's own inbox.
  if (details.trim() && await emailUser(userId, `kerr report: ${spoken.slice(0, 80)}`, `${spoken}\n\n${details}`).catch(() => false)) used.push('email');
  taskEvent(taskId, 'note', used.length ? `Result sent by ${[...new Set(used)].join(' and ')}` : 'Result saved here. Add your phone or email in Account to get results sent to you.', { details_len: details.length });
}

export function registerJobHandlers() {
  registerJob('task.run', async ({ taskId }) => {
    try {
      const r = await runTask(taskId);
      if (r) await deliverResult(getTask(taskId)!.user_id, taskId, r.deliver, r.spoken, r.details);
    } catch (e) {
      setTaskStatus(taskId, 'failed', { spoken: 'Something went wrong while working on your task.' });
      taskEvent(taskId, 'error', (e as Error).message);
      throw e;
    }
  });

  registerJob('task.resume', async ({ taskId, approvalId }) => {
    const a = getApproval(approvalId)!;
    const msg = a.status === 'cancelled' ? 'You cancelled the action. Task stopped.' : a.status === 'expired' ? 'The approval expired, so nothing was sent.' : 'Approved; executing.';
    taskEvent(taskId, 'note', msg);
    if (a.status === 'cancelled' || a.status === 'expired') setTaskStatus(taskId, 'cancelled');
  });

  registerJob('approval.call', async ({ approvalId, attempt }) => {
    const a = getApproval(approvalId);
    if (!a || a.status !== 'pending') return;
    const user = getUser(a.user_id)!;
    if (user.sms_only || (user.paused_until && user.paused_until > new Date().toISOString())) {
      enqueue('approval.sms_fallback', { approvalId });
      return;
    }
    setStatus(approvalId, 'calling');
    try {
      await placeCall({ userId: a.user_id, purpose: 'approval', approvalId, taskId: a.task_id ?? undefined, attempt });
    } catch (e) {
      setStatus(approvalId, 'pending');
      throw e;
    }
  });

  registerJob('approval.retry', async ({ approvalId, attempt }) => {
    const a = getApproval(approvalId);
    if (!a || !['pending', 'calling'].includes(a.status)) return;
    if (a.status === 'calling') setStatus(approvalId, 'pending');
    const delay = RETRY_DELAYS[attempt - 1];
    if (delay !== undefined) enqueue('approval.call', { approvalId, attempt: attempt + 1 }, { delaySeconds: delay });
    else enqueue('approval.sms_fallback', { approvalId });
  });

  registerJob('approval.sms_fallback', async ({ approvalId }) => {
    const a = getApproval(approvalId);
    if (!a || !['pending', 'calling'].includes(a.status)) return;
    const user = getUser(a.user_id)!;
    const link = config.PUBLIC_BASE_URL ? ` Review: ${config.WEB_ORIGIN}/approvals/${a.id}` : '';
    // Neutral text: no action details in messages. Approval itself still requires a call.
    await messageUser(user.id, `kerr: a request is waiting for your decision and expires ${new Date(a.expires_at).toLocaleString()}. Reply CALL ME to get a call.${link}`, { subject: 'A request is waiting for you' });
  });

  registerJob('approval.expire', async ({ approvalId }) => expireIfDue(approvalId));

  registerJob('approval.execute', async ({ approvalId, actionHash }) => { await executeApproval(approvalId, actionHash); });

  registerJob('approval.webhook', async ({ approvalId }) => {
    const a = getApproval(approvalId)!;
    if (!a.callback_url) return;
    const body = JSON.stringify({ type: 'approval.completed', data: approvalView(a) });
    const res = await fetch(a.callback_url, { method: 'POST', headers: { 'content-type': 'application/json', 'X-PAH-Signature': signWebhook(body) }, body, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`webhook ${res.status}`);
  });
}
