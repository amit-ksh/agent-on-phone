import { AgentMailClient } from 'agentmail';
import type { Action } from '@pah/core';
import { config } from '../config.ts';
import { newId, run } from '../db/index.ts';

let client: AgentMailClient | undefined;
export const agentmail = () => (client ??= new AgentMailClient({ apiKey: config.AGENTMAIL_API_KEY! }));

const FOOTER = '\n\n--\nSent by an AI assistant (kerr) on behalf of its user, with their approval. Replies come back to this assistant.';

/** Executes an approved send_email from the agent inbox. Reply-To is the same inbox so replies feed the task. */
export async function sendApprovedEmail(a: { userId: string; taskId: string | null; approvalId: string; inboxId: string }, action: Extract<Action, { type: 'send_email' }>) {
  const p = action.payload;
  const text = p.body + FOOTER;
  const res = p.reply_to_message_id
    ? await agentmail().inboxes.messages.reply(a.inboxId, p.reply_to_message_id, { text })
    : await agentmail().inboxes.messages.send(a.inboxId, { to: p.to, cc: p.cc, subject: p.subject, text, replyTo: a.inboxId });
  for (const to of p.to) {
    run('INSERT INTO messages (id, user_id, task_id, approval_id, channel, direction, provider_message_id, provider_thread_id, counterparty, subject, body) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      newId('msg'), a.userId, a.taskId, a.approvalId, 'email', 'outbound', res.messageId, res.threadId, to.toLowerCase(), p.subject, p.body);
  }
  return { status: 'sent', message_id: res.messageId, thread_id: res.threadId };
}
