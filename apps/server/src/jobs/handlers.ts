import { callMode, registerOrchestratorJobs, ring } from '../orchestrator/index.ts';
import { approvalView, expireIfDue, getApproval, setStatus, signWebhook } from '../approvals/engine.ts';
import { getTask, setTaskStatus, settleTask, taskEvent } from '../agent/tasks.ts';
import { FROM_A_PERSON, runTask } from '../agent/worker.ts';
import { afterGoalRun, goalForTask } from '../goals/index.ts';
import { getUser } from '../core/users.ts';
import { isPublicUrl } from '../forms/browser.ts';
import { executeApproval } from '../executors/index.ts';
import { placeCall } from '../voice/calls.ts';
import { mentionOnCall, tellOnCall } from '../voice/live.ts';
import { answeringOn, emailUser, messageUser, whereAsked } from '../notify/index.ts';
import { registerJob } from './queue.ts';

/** A full report is emailed only when there is more to it than the message already says. */
const REPORT_MIN = 400;

/** Brings a finished task to the user once: by message, or by the call they asked for. Long reports also go to their inbox. */
export async function deliverResult(userId: string, taskId: string, deliver: string, spoken: string, details: string) {
  const user = getUser(userId)!;
  // Asked on a call that is still going on: say it there.
  if (tellOnCall(userId, taskId, spoken)) return void taskEvent(taskId, 'note', 'Told you on the call');
  // Asked by email: the whole answer goes in the reply.
  if (deliver !== 'call' && whereAsked(taskId)?.by === 'email') {
    const how = await messageUser(userId, `Agent-O-Phone: ${spoken}${details.trim() && details.trim() !== spoken.trim() ? `\n\n${details.trim()}` : ''}`.slice(0, 20_000), { taskId, subject: 'Your task is done' }).catch(() => 'none' as const);
    return void taskEvent(taskId, 'note', how === 'none' ? 'Result saved here' : `Result sent by ${how}`);
  }
  const emailed = details.trim().length >= REPORT_MIN && await emailUser(userId, `Agent-O-Phone report: ${spoken.slice(0, 80)}`, `${spoken}\n\n${details}`).catch(() => false);
  let how = '';
  if (deliver === 'call' && callMode(user) !== 'never' && user.phone_verified_at) {
    await placeCall({ userId, purpose: 'report', taskId }).then(() => { how = 'call'; }, (e) => taskEvent(taskId, 'note', `Couldn't call you: ${(e as Error).message}`));
  }
  if (!how) {
    const sent = await messageUser(userId, `Agent-O-Phone: ${spoken}${emailed ? ' The full report is in your email.' : ''}`.slice(0, 600), { taskId, subject: 'Your task is done' }).catch(() => 'none' as const);
    if (sent !== 'none') how = sent;
    // Asked in the chat a moment ago, and now they are on the phone with Agent-O-Phone.
    if (Date.parse(getTask(taskId)?.created_at ?? '') > Date.now() - 20 * 60_000) mentionOnCall(userId, spoken);
  }
  const used = [how, emailed && how !== 'email' ? 'email' : ''].filter(Boolean);
  taskEvent(taskId, 'note', used.length ? `Result sent by ${used.join(' and ')}` : 'Result saved here. Add your phone or email in Account to get results sent to you.', { details_len: details.length });
}

/**
 * The work itself broke (no answer from the AI, a bug). It isn't started again by itself, because part of it may be
 * done, but the person is always told: they were promised a message.
 */
async function taskBroke(taskId: string, why: string) {
  const t = getTask(taskId);
  if (!t) return; // the account was deleted meanwhile
  const spoken = 'Something went wrong on my side, so I stopped.';
  setTaskStatus(taskId, 'failed', { spoken });
  taskEvent(taskId, 'error', why);
  const goal = goalForTask(taskId);
  if (goal) return void await afterGoalRun(goal.id, taskId, { spoken });
  if (tellOnCall(t.user_id, taskId, `${spoken} Please ask me again in a few minutes.`)) return;
  const [asked = '', attached] = t.prompt.split('\n\n');
  const short = asked.length > 80 ? `${asked.slice(0, 80)}…` : asked;
  // The button sends the same words again. Its id has a limit, and a file or a longer text wouldn't fit in it.
  const again = !attached && asked.length <= 190 && FROM_A_PERSON.includes(t.source) ? [{ title: 'Try again', id: `say:${asked}` }] : [];
  await messageUser(t.user_id, `Agent-O-Phone: Something went wrong on my side with "${short}", so I stopped. Please send it again in a few minutes.`, { taskId, subject: "I couldn't finish that", buttons: again }).catch(() => {});
}

export function registerJobHandlers() {
  registerOrchestratorJobs();
  registerJob('task.run', async ({ taskId, quick }) => {
    try {
      const r = await answeringOn(getTask(taskId)?.user_id ?? '', whereAsked(taskId), () => runTask(taskId, quick === true));
      if (r) await deliverResult(getTask(taskId)!.user_id, taskId, r.deliver, r.spoken, r.details);
    } catch (e) {
      console.error(`[task ${taskId}]`, (e as Error).message);
      await taskBroke(taskId, (e as Error).message);
    }
  });

  /** Still working after a few seconds: say so once. Anything quicker already sent its result or its question. */
  registerJob('task.ack', async ({ taskId }) => {
    const t = getTask(taskId);
    if (t && ['queued', 'running'].includes(t.status)) await messageUser(t.user_id, whereAsked(taskId)?.by === 'email' ? "Agent-O-Phone: I'm on it. I'll reply here when it's done." : "Agent-O-Phone: I'm on it. I'll message you when it's done.", { taskId, subject: "I'm on it" });
  });

  /** "Call me back": from a call Agent-O-Phone placed, the user's own things can be said aloud, and what waits for a yes can get one. */
  registerJob('call.back', async ({ userId, waiting }) => { if (!(waiting && await ring(userId, true))) await placeCall({ userId, purpose: 'intake' }); });

  registerJob('task.resume', async ({ taskId, approvalId }) => {
    const a = getApproval(approvalId)!;
    const msg = a.status === 'cancelled' ? 'You said no, so nothing was done.' : a.status === 'expired' ? 'The approval expired, so nothing was sent.' : 'Approved; executing.';
    taskEvent(taskId, 'note', msg);
    // A goal run goes on whatever happens to one of its items; only a task that was waiting for this stops.
    if (a.status === 'cancelled' || a.status === 'expired') settleTask(taskId);
  });

  /** The user asked to be called about one request (dashboard "Call me now"). */
  registerJob('approval.call', async ({ approvalId }) => {
    const a = getApproval(approvalId);
    if (!a || a.status !== 'pending') return;
    setStatus(approvalId, 'calling');
    try {
      await placeCall({ userId: a.user_id, purpose: 'approval', approvalId, taskId: a.task_id ?? undefined });
    } catch (e) {
      setStatus(approvalId, 'pending');
      throw e;
    }
  });

  /** The result call wasn't answered, or they'd rather read it. */
  registerJob('report.message', async ({ taskId }) => {
    const t = getTask(taskId);
    const spoken = t?.result_json ? (JSON.parse(t.result_json) as { spoken?: string }).spoken : undefined;
    if (t && spoken) await messageUser(t.user_id, `Agent-O-Phone: ${spoken}`.slice(0, 600), { subject: 'Your task is done' });
  });

  registerJob('approval.expire', async ({ approvalId }) => expireIfDue(approvalId));

  registerJob('approval.execute', async ({ approvalId, actionHash }) => { await executeApproval(approvalId, actionHash); });

  registerJob('approval.webhook', async ({ approvalId }) => {
    const a = getApproval(approvalId)!;
    if (!a.callback_url) return;
    const body = JSON.stringify({ type: 'approval.completed', data: approvalView(a) });
    // Anyone with an account can name an address, so it must not lead into this server's own network.
    if (!(await isPublicUrl(a.callback_url))) return;
    const res = await fetch(a.callback_url, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', 'X-PAH-Signature': signWebhook(body) }, body, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`webhook ${res.status}`);
  });
}
