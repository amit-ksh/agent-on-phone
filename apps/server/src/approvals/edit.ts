import { Action } from '@pah/core';
import { chatJson } from '../llm/index.ts';
import { applyEdit, effectiveAction, getApproval } from './engine.ts';

/** Rewrites an action the way the user asked, by voice or message. The result has a new hash and needs its own yes. */
export async function editByInstruction(id: string, instruction: string, channel: 'voice' | 'whatsapp') {
  const next = await chatJson<Action>('smart', [
    { role: 'system', content: 'You edit a structured action JSON according to the user\'s instruction. Return the full updated action JSON with the same "type" and only the requested change. Keep the same keys. Do not add recipients unless asked.' },
    { role: 'user', content: `Action: ${JSON.stringify(effectiveAction(getApproval(id)!))}\nInstruction: ${instruction}` },
  ], 3000);
  return applyEdit(id, Action.parse(next), channel);
}
