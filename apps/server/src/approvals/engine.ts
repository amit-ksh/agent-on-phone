import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { Action, actionHash, canTransition, classifyRisk, tierNeedsSmsCode, type ApprovalStatus, type CreateApprovalRequest, type RiskTier } from '@pah/core';
import { audit, newId, now, one, run, all, tx } from '../db/index.ts';
import { config } from '../config.ts';
import { bus } from '../events.ts';
import { enqueue, enqueueOnce } from '../jobs/queue.ts';
import { issueReceipt } from '../core/receipts.ts';
import { checkInProblem } from '../core/checkin.ts';
import { toUtc } from '../core/clock.ts';
import { getUser, type User } from '../core/users.ts';
import type { AgentPolicy } from '../core/apikeys.ts';
import { checkRules, rulesOf } from '../core/rules.ts';
import { codeToPhone, messageUser } from '../notify/index.ts';
import { whatsAppOpen } from '../notify/whatsapp.ts';
import { withFiles } from '../files/store.ts';
import { connectedMailApp } from '../executors/email.ts';
import { chooseApp } from '../integrations/choose.ts';
import { offerConnect } from '../integrations/connect.ts';
import { ApiError } from '../core/errors.ts';
import { prepareToolCall } from '../integrations/tools.ts';

export interface ApprovalRow {
  id: string; user_id: string; task_id: string | null; agent_id: string | null; summary: string;
  action_json: string; edited_action_json: string | null; action_hash: string; tier: RiskTier; risk_reasons_json: string;
  status: ApprovalStatus; options_json: string; context_urls_json: string; confirmed_via_json: string; receipt: string | null;
  execution_json: string | null; callback_url: string | null; idempotency_key: string | null; sms_code_hash: string | null;
  sms_code_expires_at: string | null; sms_code_attempts: number; expires_at: string; decided_at: string | null; created_at: string;
}

export { ApiError } from '../core/errors.ts';

export const getApproval = (id: string) => one<ApprovalRow>('SELECT * FROM approvals WHERE id = ?', id);
export const effectiveAction = (a: ApprovalRow): Action => JSON.parse(a.edited_action_json ?? a.action_json);

function knownRecipients(userId: string) {
  const rows = all<{ counterparty: string }>("SELECT DISTINCT lower(counterparty) counterparty FROM messages WHERE user_id = ? AND channel = 'email' AND direction = 'outbound'", userId);
  return new Set(rows.map((r) => r.counterparty));
}

/** What one yes may cover when it is for many calls, checked again after every change. */
function checkCalls(user: User, action: Action) {
  const why = action.type === 'check_in_calls' ? checkInProblem(user, action.payload) : null;
  if (why) throw new ApiError(422, 'not_allowed', why);
}

function enforcePolicy(action: Action, policy: AgentPolicy | undefined) {
  if (!policy) return;
  if (policy.allowed_actions?.length && !policy.allowed_actions.includes(action.type)) throw new ApiError(403, 'policy_denied', `action type ${action.type} is not allowed for this agent`);
  if (action.type === 'payment' && policy.max_amount_cents != null && action.payload.amount_cents > policy.max_amount_cents) throw new ApiError(403, 'policy_denied', 'amount exceeds this agent\'s limit');
  if (action.type === 'tool_call' && policy.allowed_toolkits?.length && !policy.allowed_toolkits.includes(action.payload.toolkit)) throw new ApiError(403, 'policy_denied', `app ${action.payload.toolkit} is not allowed for this agent`);
  if (action.type === 'send_email' && policy.allowed_recipients?.length) {
    const bad = action.payload.to.filter((r) => !policy.allowed_recipients!.some((p) => p.startsWith('@') ? r.endsWith(p) : r === p));
    if (bad.length) throw new ApiError(403, 'policy_denied', `recipient not allowed: ${bad.join(', ')}`);
  }
}

/**
 * Before anyone is phoned, the app that will run the action must be connected (and a tool must exist; its hints
 * feed the risk rules). If it isn't connected, the user gets a one-use sign-in link on their phone.
 */
async function requireConnectedApp(userId: string, action: Action, taskId?: string) {
  try {
    if (action.type === 'tool_call') return (await prepareToolCall(userId, action.payload)).meta.tags;
    if (action.type === 'send_email' && !(await connectedMailApp(userId))) {
      throw new ApiError(409, 'app_not_connected', 'connect Gmail or Outlook so Agent-O-Phone can send from your own address');
    }
  } catch (e) {
    if (e instanceof ApiError && e.code === 'app_not_connected') {
      // An agent's tool belongs to one app. An email can go from whichever they use.
      await offerConnect(userId, action.type === 'tool_call' ? action.payload.toolkit : chooseApp(getUser(userId)!, 'gmail', { connected: [] }).ask!, taskId).catch(() => null);
    }
    throw e;
  }
  return undefined;
}

/**
 * Creates an approval. Low-tier actions are approved by policy (no call) and get a receipt straight away;
 * pass `inline` when the caller will execute it itself and wants the result in the same request.
 */
export async function createApproval(input: CreateApprovalRequest & { userId: string; agentId?: string; taskId?: string; policy?: AgentPolicy; inline?: boolean; deferAsk?: boolean; /** The action was built by the server from the live page. */ prepared?: boolean }) {
  if (input.action.type === 'submit_form' && !input.prepared) throw new ApiError(422, 'unsupported', 'forms are prepared by Agent-O-Phone: give it a task with the page address instead');
  if (input.action.type === 'check_in_calls' && !input.prepared) throw new ApiError(422, 'unsupported', 'regular calls to someone are planned by Agent-O-Phone: give it a task instead');
  if (input.action.type === 'order' && !input.prepared) throw new ApiError(422, 'unsupported', 'orders are prepared by Agent-O-Phone from the store itself: give it a task instead');
  input = { ...input, action: withFiles(input.userId, input.action) };
  if (input.idempotency_key && input.agentId) {
    const dup = one<ApprovalRow>('SELECT * FROM approvals WHERE agent_id = ? AND idempotency_key = ?', input.agentId, input.idempotency_key);
    if (dup) {
      if (dup.action_hash !== actionHash(input.action)) throw new ApiError(409, 'conflict', 'idempotency key reused with a different action');
      return dup;
    }
  }
  enforcePolicy(input.action, input.policy);
  const user = getUser(input.userId);
  if (!user) throw new ApiError(404, 'not_found', 'user not found');
  checkRules(rulesOf(user), input.action);
  checkCalls(user, input.action);
  const toolTags = await requireConnectedApp(user.id, input.action, input.taskId);
  const risk = classifyRisk(input.action, { preset: user.safety_preset, knownRecipients: knownRecipients(user.id), toolTags });
  const id = newId('apr');
  const hash = actionHash(input.action);
  const expiresAt = new Date(Date.now() + input.expires_in * 1000).toISOString();
  const lowTier = risk.tier === 'low';
  const receipt = lowTier ? await issueReceipt({ userId: user.id, agentId: input.agentId ?? null, actionHash: hash, tier: risk.tier, approvedVia: ['policy'] }) : null;
  run(
    `INSERT INTO approvals (id, user_id, task_id, agent_id, summary, action_json, action_hash, tier, risk_reasons_json, status, options_json, context_urls_json, confirmed_via_json, callback_url, idempotency_key, expires_at, decided_at, receipt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, user.id, input.taskId ?? null, input.agentId ?? null, input.summary, JSON.stringify(input.action), hash, risk.tier, JSON.stringify(risk.reasons),
    lowTier ? 'approved' : 'pending', JSON.stringify(input.options), JSON.stringify(input.context_urls ?? []), JSON.stringify(lowTier ? ['policy'] : []),
    input.callback_url ?? null, input.idempotency_key ?? null, expiresAt, lowTier ? now() : null, receipt,
  );
  audit({ userId: user.id, approvalId: id, actionHash: hash, event: 'approval.created', actor: input.agentId ? `agent:${input.agentId}` : 'system', detail: { tier: risk.tier, reasons: risk.reasons } });
  if (input.agentId) run('UPDATE agents SET first_request_at = COALESCE(first_request_at, ?) WHERE id = ?', now(), input.agentId);
  // The orchestrator decides how to ask, after a moment so several requests go out together. A goal asks once, after its run.
  if (!lowTier) { if (!input.deferAsk) enqueueOnce('reach.ask', { userId: user.id }, { delaySeconds: 4 }); }
  else if (!input.inline) enqueue('approval.execute', { approvalId: id, actionHash: hash });
  enqueue('approval.expire', { approvalId: id }, { delaySeconds: input.expires_in + 1 });
  bus.emit({ type: 'approval.updated', approvalId: id, status: lowTier ? 'approved' : 'pending' });
  return getApproval(id)!;
}

export function setStatus(id: string, to: ApprovalStatus) {
  const a = getApproval(id);
  if (!a) throw new ApiError(404, 'not_found', 'approval not found');
  if (a.status === to) return a;
  if (!canTransition(a.status, to)) throw new ApiError(409, 'conflict', `cannot move approval from ${a.status} to ${to}`);
  run('UPDATE approvals SET status = ? WHERE id = ?', to, id);
  bus.emit({ type: 'approval.updated', approvalId: id, status: to });
  return getApproval(id)!;
}

const TIER_RANK: Record<RiskTier, number> = { low: 0, medium: 1, high: 2 };

/**
 * Replace the action after an edit by voice or in the dashboard. The new canonical action gets a new hash; any earlier consent no longer applies.
 * Risk is re-computed and can only go up (an edit adding a new recipient or a destructive argument raises it).
 */
export async function applyEdit(id: string, newAction: Action, channel: 'voice' | 'dashboard' | 'whatsapp' = 'voice') {
  const a = getApproval(id)!;
  const parsed = Action.parse(withFiles(a.user_id, newAction));
  const current = effectiveAction(a);
  if (parsed.type === 'order') throw new ApiError(422, 'unsupported', 'an order can\'t be changed, because the store sets the prices: say no and ask for a new one');
  if (parsed.type !== current.type) throw new ApiError(422, 'unsupported', 'an edit cannot change the action type');
  if (parsed.type === 'tool_call' && current.type === 'tool_call' && (parsed.payload.tool !== current.payload.tool || parsed.payload.toolkit !== current.payload.toolkit)) throw new ApiError(422, 'unsupported', 'an edit cannot change which app or tool runs');
  const user = getUser(a.user_id)!;
  checkRules(rulesOf(user), parsed);
  checkCalls(user, parsed);
  const toolTags = parsed.type === 'tool_call' ? (await prepareToolCall(user.id, parsed.payload)).meta.tags : undefined;
  const risk = classifyRisk(parsed, { preset: user.safety_preset, knownRecipients: knownRecipients(user.id), toolTags });
  const tier = TIER_RANK[risk.tier] > TIER_RANK[a.tier] ? risk.tier : a.tier;
  const reasons = tier === a.tier ? JSON.parse(a.risk_reasons_json) : risk.reasons;
  const hash = actionHash(parsed);
  run('UPDATE approvals SET edited_action_json = ?, action_hash = ?, tier = ?, risk_reasons_json = ?, sms_code_hash = NULL WHERE id = ?', JSON.stringify(parsed), hash, tier, JSON.stringify(reasons), id);
  audit({ userId: a.user_id, approvalId: id, actionHash: hash, event: 'approval.changed', actor: 'user', channel, detail: { previous_hash: a.action_hash, tier } });
  return getApproval(id)!;
}

const codeHash = (id: string, code: string) => createHmac('sha256', config.API_KEY_PEPPER).update(`${id}:${code}`).digest('hex');

/** Sends the 6-digit code for high-risk approvals to the user's phone (WhatsApp or SMS). */
export async function sendApprovalCode(id: string) {
  const a = getApproval(id)!;
  const user = getUser(a.user_id)!;
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  run('UPDATE approvals SET sms_code_hash = ?, sms_code_expires_at = ?, sms_code_attempts = 0 WHERE id = ?', codeHash(id + a.action_hash, code), new Date(Date.now() + 5 * 60_000).toISOString(), id);
  // On WhatsApp's template if it has been quiet for a day; otherwise a normal message, with email as the fallback.
  if (config.TWILIO_TEMPLATE_CODE && !whatsAppOpen(user.id)) { try { return await codeToPhone(user.id, code, code); } catch { /* use the normal way */ } }
  await messageUser(user.id, `Agent-O-Phone code: ${code}. Read it to your assistant to approve. Never share it with anyone else.`, { subject: 'Your Agent-O-Phone code', usual: true });
}

export function checkSmsCode(id: string, code: string): 'ok' | 'wrong' | 'expired' | 'locked' {
  const a = getApproval(id)!;
  if (!a.sms_code_hash || !a.sms_code_expires_at || a.sms_code_expires_at < now()) return 'expired';
  if (a.sms_code_attempts >= 3) return 'locked';
  const ok = timingSafeEqual(Buffer.from(a.sms_code_hash), Buffer.from(codeHash(id + a.action_hash, code)));
  if (!ok) run('UPDATE approvals SET sms_code_attempts = sms_code_attempts + 1 WHERE id = ?', id);
  return ok ? 'ok' : a.sms_code_attempts + 1 >= 3 ? 'locked' : 'wrong';
}

/** A yes is used at once, so its receipt is short. Regular calls are the exception: theirs ends with the last day the user said yes to. */
function lastsFor(action: Action): number | undefined {
  if (action.type !== 'check_in_calls') return undefined;
  const { until, zone } = action.payload;
  return Math.max(900, Math.ceil((Date.parse(toUtc(until, '23:59', zone)) - Date.now()) / 1000));
}

/** The only place an approval becomes approved. Called from the outbound call, approvals/dashboard.ts (after a phone code) and WhatsApp answers in orchestrator/. */
export async function decide(id: string, decision: 'approve' | 'cancel', via: string[]) {
  const a = getApproval(id)!;
  if (decision === 'cancel') return cancelApproval(id, via);
  if (tierNeedsSmsCode(a.tier) && !via.includes('sms')) throw new ApiError(403, 'sms_required', 'high-risk actions need the code');
  const status: ApprovalStatus = a.edited_action_json ? 'edited' : 'approved';
  const receipt = await issueReceipt({ userId: a.user_id, agentId: a.agent_id, actionHash: a.action_hash, tier: a.tier, approvedVia: via, ttlSeconds: lastsFor(effectiveAction(a)) });
  tx(() => { setStatus(id, status); run('UPDATE approvals SET decided_at = ?, confirmed_via_json = ?, receipt = ?, sms_code_hash = NULL WHERE id = ?', now(), JSON.stringify(via), receipt, id); });
  audit({ userId: a.user_id, approvalId: id, actionHash: a.action_hash, event: `approval.${status}`, actor: 'user', channel: via.join('+') });
  enqueue('approval.execute', { approvalId: id, actionHash: a.action_hash });
  return afterDecision(a);
}

/** Saying no is always allowed, from a call or from the owner's dashboard; it never runs anything. */
export function cancelApproval(id: string, via: string[]) {
  const a = getApproval(id)!;
  tx(() => { setStatus(id, 'cancelled'); run('UPDATE approvals SET decided_at = ?, confirmed_via_json = ? WHERE id = ?', now(), JSON.stringify(via), id); });
  audit({ userId: a.user_id, approvalId: id, actionHash: a.action_hash, event: 'approval.cancelled', actor: 'user', channel: via.join('+') });
  return afterDecision(a);
}

function afterDecision(a: ApprovalRow) {
  toldNo(a);
  if (a.callback_url) enqueue('approval.webhook', { approvalId: a.id }, { maxAttempts: 8 });
  if (a.task_id) enqueue('task.resume', { taskId: a.task_id, approvalId: a.id });
  return getApproval(a.id)!;
}

export function expireIfDue(id: string) {
  const a = getApproval(id);
  if (!a || !['pending', 'calling'].includes(a.status) || a.expires_at > now()) return;
  setStatus(id, 'expired');
  audit({ userId: a.user_id, approvalId: id, actionHash: a.action_hash, event: 'approval.expired', actor: 'system' });
  toldNo(a);
  if (a.callback_url) enqueue('approval.webhook', { approvalId: id }, { maxAttempts: 8 });
  if (a.task_id) enqueue('task.resume', { taskId: a.task_id, approvalId: id });
}

/** Regular calls that didn't get a yes: the job that asked for them has to know (goals/checkins.ts). */
const toldNo = (a: ApprovalRow) => { if (effectiveAction(a).type === 'check_in_calls' && ['cancelled', 'expired'].includes(getApproval(a.id)!.status)) enqueue('check_in.decided', { approvalId: a.id }); };

/** Public API shape (docs/04_API_Specification.md). */
export function approvalView(a: ApprovalRow) {
  return {
    approval_id: a.id,
    status: a.status,
    summary: a.summary,
    tier: a.tier,
    risk_reasons: JSON.parse(a.risk_reasons_json),
    action: JSON.parse(a.action_json),
    edited_payload: a.edited_action_json ? JSON.parse(a.edited_action_json).payload : null,
    action_hash: a.action_hash,
    confirmed_via: JSON.parse(a.confirmed_via_json),
    receipt: a.receipt,
    execution: a.execution_json ? JSON.parse(a.execution_json) : null,
    expires_at: a.expires_at,
    created_at: a.created_at,
  };
}

export function signWebhook(body: string, t = Math.floor(Date.now() / 1000)) {
  const sig = createHmac('sha256', config.WEBHOOK_SIGNING_SECRET).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${sig}`;
}

export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
