import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { Action } from '@pah/core';
import { config } from '../config.ts';
import { ApiError } from '../core/errors.ts';
import { getUser } from '../core/users.ts';
import { withValues } from '../forms/index.ts';
import { audit, now, one, run } from '../db/index.ts';
import { codeToPhone } from '../notify/index.ts';
import { listLine } from '../orchestrator/summary.ts';
import { applyEdit, approvalView, decide, effectiveAction, getApproval, type ApprovalRow } from './engine.ts';

/**
 * Deciding from the dashboard instead of a call.
 *
 * Reaching the dashboard is not proof of being the user: a coding agent on the same computer can call its API.
 * So approving first needs a code that only goes to the user's phone (never by email, which agents may read).
 * The code unlocks approving for a few minutes, for the browser tab that entered it. High-risk actions stay on calls.
 */
const CODE_TTL_MS = 5 * 60_000;
const UNLOCK_TTL_MS = 10 * 60_000;
const CODE_GAP_MS = 20_000;
const CODES_PER_HOUR = 6;
const TRIES = 3;

/** An approval as the dashboard shows it. The words come from the action itself: the asking agent's own could say something else. */
export const shownApproval = async (a: ApprovalRow, agent: string) => ({ ...approvalView(a), summary: await listLine(effectiveAction(a), ['pending', 'calling'].includes(a.status)), agent });

interface Code { hash: string; expires: number; tries: number; sent: number[] }

const read = <T>(key: string): T | undefined => {
  const row = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
  return row && (JSON.parse(row.value) as T);
};
const write = (key: string, value: unknown) => run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
const codeKey = (userId: string) => `dash-code:${userId}`;
const unlockKey = (token: string) => `dash-unlock:${createHash('sha256').update(token).digest('hex')}`;
const hashCode = (userId: string, code: string) => createHmac('sha256', config.API_KEY_PEPPER).update(`dashboard:${userId}:${code}`).digest('hex');

export async function sendUnlockCode(userId: string, send: typeof codeToPhone = codeToPhone) {
  const user = getUser(userId);
  if (!user?.phone || !user.phone_verified_at) throw new ApiError(409, 'no_phone', 'Add your phone number in Account first.');
  const t = Date.now();
  const sent = (read<Code>(codeKey(userId))?.sent ?? []).filter((x) => x > t - 3600_000);
  if (sent.length && t - sent.at(-1)! < CODE_GAP_MS) throw new ApiError(429, 'too_soon', 'A code was just sent. Wait a few seconds before asking for another.');
  if (sent.length >= CODES_PER_HOUR) throw new ApiError(429, 'too_many_codes', 'Too many codes this hour. Use "Call me now" instead.');
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  write(codeKey(userId), { hash: hashCode(userId, code), expires: t + CODE_TTL_MS, tries: 0, sent: [...sent, t] } satisfies Code);
  try {
    await send(userId, `Agent-O-Phone dashboard code: ${code}. Enter it only in your own dashboard to approve there for 10 minutes. If you didn't ask for this, ignore it: nothing happens without it.`, code);
  } catch {
    throw new ApiError(502, 'not_sent', 'The code couldn\'t be sent to your phone. Use "Call me now" instead.');
  }
}

/** Swaps the code for a token that lets this browser tab approve for a few minutes. */
export function unlock(userId: string, code: string) {
  const c = read<Code>(codeKey(userId));
  if (!c?.hash || c.expires < Date.now()) throw new ApiError(400, 'code_expired', 'That code has expired. Ask for a new one.');
  if (c.tries >= TRIES) throw new ApiError(429, 'code_locked', 'Too many wrong codes. Ask for a new one.');
  if (!timingSafeEqual(Buffer.from(c.hash), Buffer.from(hashCode(userId, code)))) {
    write(codeKey(userId), { ...c, tries: c.tries + 1 });
    audit({ userId, event: 'dashboard.code_wrong', actor: 'user', channel: 'dashboard' });
    throw new ApiError(400, 'code_wrong', "That code doesn't match. Check it and try again.");
  }
  write(codeKey(userId), { ...c, hash: '', expires: 0 }); // one use; `sent` stays for the hourly limit
  run("DELETE FROM kv WHERE key LIKE 'dash-unlock:%' AND json_extract(value, '$.expires') < ?", Date.now());
  const token = randomBytes(32).toString('base64url');
  const expires = Date.now() + UNLOCK_TTL_MS;
  write(unlockKey(token), { userId, expires });
  audit({ userId, event: 'dashboard.unlocked', actor: 'user', channel: 'dashboard' });
  return { token, expires_at: new Date(expires).toISOString() };
}

export function isUnlocked(userId: string, token: unknown) {
  if (typeof token !== 'string' || !token) return false;
  const u = read<{ userId: string; expires: number }>(unlockKey(token));
  return !!u && u.userId === userId && u.expires > Date.now();
}

/** The approval, if it can be decided here and is still the version the user is looking at. */
function open(userId: string, id: string, hash: unknown): ApprovalRow {
  const a = getApproval(id);
  if (!a || a.user_id !== userId) throw new ApiError(404, 'not_found', 'That request no longer exists.');
  if (a.status === 'calling') throw new ApiError(409, 'on_call', "You're on a call about this. Answer there, or hang up first.");
  if (a.status !== 'pending' || a.expires_at <= now()) throw new ApiError(409, 'not_waiting', 'This request is no longer waiting.');
  if (a.action_hash !== hash) throw new ApiError(409, 'changed', 'This request changed since you opened it. Check it again.');
  return a;
}

export async function approveInDashboard(userId: string, id: string, hash: unknown, token: unknown) {
  if (!isUnlocked(userId, token)) throw new ApiError(401, 'unlock_required', 'Enter the code from your phone first.');
  const a = open(userId, id, hash);
  if (a.tier === 'high') throw new ApiError(403, 'call_required', 'High-risk actions are approved on a call.');
  return decide(a.id, 'approve', ['dashboard', 'sms']);
}

/** Changes plain text or number fields that the action already has. The result is a new action that needs its own yes. */
export async function editInDashboard(userId: string, id: string, hash: unknown, fields: Record<string, unknown>) {
  const a = open(userId, id, hash);
  const action = effectiveAction(a);
  if (action.type === 'order') throw new ApiError(422, 'invalid_edit', "An order can't be changed here. Say no, and ask Agent-O-Phone for a new one.");
  if (action.type === 'submit_form') {
    const values = new Map(Object.entries(fields).map(([k, v]) => [k, String(v)]));
    if ([...values.keys()].some((k) => !action.payload.fields.some((f) => f.key === k && !f.file))) throw new ApiError(422, 'invalid_edit', "That part of the form can't be changed here.");
    let payload;
    try { payload = withValues(action.payload, values); } catch (e) { throw new ApiError(422, 'invalid_edit', `${(e as Error).message}.`); }
    return applyEdit(a.id, { ...action, payload }, 'dashboard');
  }
  const target: Record<string, unknown> = { ...(action.type === 'tool_call' ? action.payload.arguments : action.payload) };
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v !== 'string' || !Object.hasOwn(target, k)) throw new ApiError(422, 'invalid_edit', `"${k}" can't be changed here.`);
    const old = target[k];
    if (action.type === 'send_email' && k === 'to') target[k] = v.split(/[,;\s]+/).filter(Boolean);
    else if (typeof old === 'number') {
      if (!v.trim() || !Number.isFinite(Number(v))) throw new ApiError(422, 'invalid_edit', `${k.replace(/_/g, ' ')} must be a number.`);
      target[k] = Number(v);
    } else if (typeof old === 'string') target[k] = v;
    else throw new ApiError(422, 'invalid_edit', `"${k}" can't be changed here. Say the change on a call instead.`);
  }
  const next = Action.safeParse(action.type === 'tool_call' ? { ...action, payload: { ...action.payload, arguments: target } } : { ...action, payload: target });
  if (!next.success) throw new ApiError(422, 'invalid_edit', `That change isn't valid: ${next.error.issues[0]?.path.slice(1).join(' ') || 'check the fields'}.`);
  return applyEdit(a.id, next.data, 'dashboard');
}
