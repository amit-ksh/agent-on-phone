import { Action } from '@pah/core';
import { getUser } from '../core/users.ts';
import { listFiles, withFiles } from '../files/store.ts';
import { withValues } from '../forms/index.ts';
import { rewriteCheckIn } from '../goals/checkins.ts';
import { chatJson } from '../llm/index.ts';
import { applyEdit, effectiveAction, getApproval } from './engine.ts';

/** Rewrites an action the way the user asked, by voice or message. The result has a new hash and needs its own yes. */
export async function editByInstruction(id: string, instruction: string, channel: 'voice' | 'whatsapp' | 'dashboard') {
  const a = getApproval(id)!;
  const action = effectiveAction(a);
  if (action.type === 'order') throw new Error('orders are made again, not changed');
  if (action.type === 'check_in_calls') return applyEdit(id, { ...action, payload: (await rewriteCheckIn(getUser(a.user_id)!, action.payload, instruction)).p }, channel);
  if (action.type === 'submit_form') {
    // Only the answers can change, so only the answers are rewritten.
    const r = await chatJson<{ values?: Record<string, unknown> }>('smart', [
      { role: 'system', content: 'You change answers in a filled-in form the way the user asks. Reply JSON {"values": {key: new answer}} with only the answers that change. Use "" to leave one empty. For fields with options, use one of them exactly.' },
      { role: 'user', content: `Form: ${JSON.stringify(action.payload.fields.filter((f) => !f.file).map(({ key, label, value, options }) => ({ key, label, value, options })))}\nInstruction: ${instruction}` },
    ], 3000);
    const values = new Map(Object.entries(r.values ?? {}).filter(([k]) => action.payload.fields.some((f) => f.key === k)).map(([k, v]) => [k, String(v ?? '')]));
    if (!values.size) throw new Error('nothing to change');
    return applyEdit(id, { ...action, payload: withValues(action.payload, values) }, channel);
  }
  const files = action.type === 'send_email' ? listFiles(a.user_id, 10).map((f) => ({ file_id: f.id, name: f.name })) : [];
  const next = await chatJson<Action>('smart', [
    { role: 'system', content: 'You edit a structured action JSON according to the user\'s instruction. Return the full updated action JSON with the same "type" and only the requested change. Keep the same keys. Do not add recipients unless asked.' + (files.length ? ` To attach a file, put {"file_id": ...} in payload.attachments, only from the user's files: ${JSON.stringify(files)}` : '') },
    { role: 'user', content: `Action: ${JSON.stringify(action)}\nInstruction: ${instruction}` },
  ], 3000);
  return applyEdit(id, Action.parse(withFiles(a.user_id, next)), channel);
}
