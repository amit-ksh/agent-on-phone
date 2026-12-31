import { randomBytes } from 'node:crypto';
import { config, publicUrl } from '../config.ts';
import { newId, now, one, run } from '../db/index.ts';
import { bus } from '../events.ts';
import { ApiError } from '../core/errors.ts';
import { callsLeft } from '../core/limits.ts';
import { upgradeHint } from '../billing/plan.ts';
import { getUser } from '../core/users.ts';
import { twilioClient } from './twilio.ts';

export type CallPurpose = 'intake' | 'approval' | 'test' | 'report' | 'review' | 'business' | 'check_in' | 'signup';

export interface CallRow { id: string; user_id: string | null; direction: string; call_sid: string | null; approval_id: string | null; task_id: string | null; purpose: CallPurpose; status: string; attempt: number; transcript_json: string }

export const getCall = (id: string) => one<CallRow>('SELECT * FROM calls WHERE id = ?', id);
export const getCallBySid = (sid: string) => one<CallRow>('SELECT * FROM calls WHERE call_sid = ?', sid);

export function recordCall(c: { direction: 'inbound' | 'outbound'; purpose: CallPurpose; userId?: string; callSid?: string; approvalId?: string; taskId?: string; attempt?: number }) {
  const id = newId('call');
  run('INSERT INTO calls (id, user_id, direction, call_sid, approval_id, task_id, purpose, attempt) VALUES (?,?,?,?,?,?,?,?)',
    id, c.userId ?? null, c.direction, c.callSid ?? null, c.approvalId ?? null, c.taskId ?? null, c.purpose, c.attempt ?? 1);
  bus.emit({ type: 'call.updated', callId: id, status: 'initiated', purpose: c.purpose });
  return id;
}

export function updateCall(id: string, fields: Partial<Pick<CallRow, 'status' | 'call_sid'>> & { answered_by?: string; outcome?: string; duration_s?: number }) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  run(`UPDATE calls SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...Object.values(fields), now(), id);
  const c = getCall(id);
  if (c && fields.status) bus.emit({ type: 'call.updated', callId: id, status: fields.status, purpose: c.purpose });
}

/** `ms`: how long they waited for this answer. */
export function appendTranscript(id: string, role: 'user' | 'assistant', text: string, ms?: number) {
  const c = getCall(id);
  if (!c) return;
  const t = JSON.parse(c.transcript_json) as unknown[];
  t.push({ role, text, at: now(), ...(ms === undefined ? {} : { ms }) });
  run('UPDATE calls SET transcript_json = ? WHERE id = ?', JSON.stringify(t), id);
  bus.emit({ type: 'call.transcript', callId: id, role, text });
}

const RANG_LATELY_MS = 2 * 3600_000;
/** Agent-O-Phone rang about something and they didn't pick up, so a call from them now is most likely about that. */
export function triedToReach(userId: string): boolean {
  const last = one<{ status: string; answered_by: string | null }>("SELECT status, answered_by FROM calls WHERE user_id = ? AND direction = 'outbound' AND purpose IN ('approval','review') AND created_at > ? ORDER BY created_at DESC, rowid DESC LIMIT 1", userId, new Date(Date.now() - RANG_LATELY_MS).toISOString());
  return !!last && (['no-answer', 'busy', 'failed', 'canceled'].includes(last.status) || !!last.answered_by?.startsWith('machine'));
}

const PASS_TTL_MS = 5 * 60_000;

/**
 * A one-use pass for the voice relay. It goes only into the TwiML we return to a signed Twilio request,
 * so knowing a call id is not enough to open the relay and speak for the user.
 */
export function issueRelayPass(callId: string): string {
  run("DELETE FROM kv WHERE key LIKE 'relay:%' AND json_extract(value, '$.expires') < ?", Date.now());
  const pass = randomBytes(24).toString('base64url');
  run('INSERT INTO kv (key, value) VALUES (?, ?)', `relay:${pass}`, JSON.stringify({ callId, expires: Date.now() + PASS_TTL_MS }));
  return pass;
}

/** Uses up a pass and returns its call, or nothing if it's unknown, expired or already used. */
export function redeemRelayPass(pass: unknown): CallRow | undefined {
  if (typeof pass !== 'string' || !pass) return undefined;
  const row = one<{ value: string }>('DELETE FROM kv WHERE key = ? RETURNING value', `relay:${pass}`);
  if (!row) return undefined;
  const { callId, expires } = JSON.parse(row.value) as { callId: string; expires: number };
  return expires >= Date.now() ? getCall(callId) : undefined;
}

/**
 * Places an outbound call to the user's verified number. Approvals only ever happen on these calls.
 * machineDetection lets /voice/outbound leave a neutral voicemail instead of reading details to a machine.
 */
export async function placeCall(p: { userId: string; purpose: CallPurpose; approvalId?: string; taskId?: string; attempt?: number }) {
  const user = getUser(p.userId);
  if (!user?.phone || !user.phone_verified_at) throw new Error('user has no verified phone');
  if (!callsLeft(user.id)) throw new ApiError(429, 'daily_limit', "I've called you as often as your plan allows for now, so let's use messages." + upgradeHint(user.id));
  const callId = recordCall({ direction: 'outbound', purpose: p.purpose, userId: user.id, approvalId: p.approvalId, taskId: p.taskId, attempt: p.attempt });
  const call = await twilioClient().calls.create({
    to: user.phone,
    from: config.TWILIO_PHONE_NUMBER!,
    url: publicUrl(`/voice/outbound?call=${callId}`),
    statusCallback: publicUrl(`/voice/status?call=${callId}`),
    statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
    machineDetection: 'Enable',
    timeout: 25,
  });
  updateCall(callId, { call_sid: call.sid, status: 'queued' });
  return { callId, callSid: call.sid };
}
