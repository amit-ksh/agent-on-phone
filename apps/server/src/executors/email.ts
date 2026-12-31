import { AgentMailClient } from 'agentmail';
import type { Action } from '@pah/core';
import { config } from '../config.ts';
import { newId, run } from '../db/index.ts';
import { apps } from '../integrations/apps.ts';
import { approvedBytes } from '../files/store.ts';
import { activeConnections } from '../integrations/tools.ts';

/** Agent-O-Phone's own mailbox: only for messages *to the user* (reports, things Agent-O-Phone made for them). */
let client: AgentMailClient | undefined;
export const agentmail = () => (client ??= new AgentMailClient({ apiKey: config.AGENTMAIL_API_KEY! }));

/** Mail apps that can send from the user's own address, in order of preference. */
export const MAIL_APPS = ['gmail', 'outlook'] as const;

export async function connectedMailApp(userId: string): Promise<(typeof MAIL_APPS)[number] | null> {
  const connected = await activeConnections(userId).catch(() => []);
  return MAIL_APPS.find((k) => connected.some((c) => c.toolkit === k)) ?? null;
}

/**
 * Executes an approved send_email from the user's own Gmail or Outlook (through Composio), exactly as approved:
 * nothing is appended, so what was read out on the call is what goes out.
 */
export async function sendEmailAsUser(a: { userId: string; taskId: string | null; approvalId: string }, action: Extract<Action, { type: 'send_email' }>) {
  const app = await connectedMailApp(a.userId);
  if (!app) throw new Error('Connect Gmail or Outlook so Agent-O-Phone can send from your own address');
  const p = action.payload;
  const [first, ...rest] = p.to;
  // Every file is checked before anything is uploaded or sent.
  const files = (p.attachments ?? []).map((f) => approvedBytes(a.userId, f));
  const tool = app === 'gmail' ? 'GMAIL_SEND_EMAIL' : 'OUTLOOK_SEND_EMAIL';
  const attachment = await Promise.all(files.map((f) => {
    const upload = apps().upload;
    if (!upload) throw new Error('files can\'t be attached on this server');
    return upload.call(apps(), app, tool, f);
  }));
  const extra = attachment.length ? { attachment } : {};
  const r = app === 'gmail'
    ? await apps().execute(a.userId, tool, { recipient_email: first, extra_recipients: rest, cc: p.cc ?? [], subject: p.subject, body: p.body, ...extra })
    : await apps().execute(a.userId, tool, { to: first, cc_emails: [...rest, ...(p.cc ?? [])], subject: p.subject, body: p.body, ...extra });
  if (!r.successful) throw new Error(r.error ?? `${app} could not send the email`);
  for (const to of p.to) {
    run('INSERT INTO messages (id, user_id, task_id, approval_id, channel, direction, counterparty, subject, body) VALUES (?,?,?,?,?,?,?,?,?)',
      newId('msg'), a.userId, a.taskId, a.approvalId, 'email', 'outbound', to.toLowerCase(), p.subject, p.body);
  }
  return { status: 'sent', via: app, log_id: r.log_id };
}
