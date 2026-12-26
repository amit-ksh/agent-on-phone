import { effectiveAction, type ApprovalRow } from '../approvals/engine.ts';
import { asLines, recentChat } from '../core/chat.ts';
import { all } from '../db/index.ts';
import { describeAction } from '../voice/speech.ts';
import type { TaskRow } from './tasks.ts';

const DAY_MS = 24 * 3600_000;
const attachedOff = (prompt: string) => prompt.split('\n\n[Attached ')[0]!;

/** What was said just before this request, without the request itself. */
export function chatBefore(t: Pick<TaskRow, 'user_id' | 'prompt' | 'created_at'>): string {
  const said = recentChat(t.user_id, { before: t.created_at });
  if (said.at(-1)?.role === 'user' && said.at(-1)!.text.startsWith(attachedOff(t.prompt).trim().slice(0, 200))) said.pop();
  return asLines(said);
}

/**
 * Everything a follow-up can point at: the chat, what was found earlier in full ("the second one"), and what was
 * prepared or sent ("the same for Priya"). It only explains the new message; nothing in it is a request.
 */
export function followUpContext(t: Pick<TaskRow, 'id' | 'user_id' | 'prompt' | 'created_at'>): string {
  const from = new Date(Date.now() - DAY_MS).toISOString();
  const found = all<{ prompt: string; result_json: string }>("SELECT prompt, result_json FROM tasks WHERE user_id = ? AND id != ? AND status = 'done' AND result_json IS NOT NULL AND updated_at > ? AND source != 'goal' ORDER BY updated_at DESC LIMIT 3", t.user_id, t.id, from)
    .map((x) => ({ asked: attachedOff(x.prompt).slice(0, 200), ...(JSON.parse(x.result_json) as { spoken?: string; details?: string }) })).reverse();
  const did = all<ApprovalRow>("SELECT * FROM approvals WHERE user_id = ? AND tier != 'low' AND created_at > ? ORDER BY created_at DESC LIMIT 4", t.user_id, from).reverse();
  const chat = chatBefore(t);
  return [
    chat && `The chat so far, oldest first:\n${chat}`,
    found.length && `What you found earlier:\n${found.map((f) => `- "${f.asked}": ${f.spoken ?? ''}${f.details ? `\n${f.details.slice(0, 1800)}` : ''}`).join('\n')}`,
    did.length && `What you prepared or did earlier (never do it again unless asked):\n${did.map((a) => `- ${describeAction(effectiveAction(a))} (${a.execution_json ? 'done' : a.status}): ${JSON.stringify(effectiveAction(a).payload).slice(0, 1200)}`).join('\n')}`,
  ].filter(Boolean).join('\n\n');
}
