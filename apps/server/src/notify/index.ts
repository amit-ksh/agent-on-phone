import { config } from '../config.ts';
import { getUser } from '../core/users.ts';
import { agentmail } from '../executors/email.ts';
import { sendMessage } from '../voice/twilio.ts';

/** What to call the message channel in speech and copy ("I've sent it to your WhatsApp"). */
export const channelName = () => (config.MESSAGE_CHANNEL === 'whatsapp' ? 'WhatsApp' : 'text messages');

/**
 * Short message to the user: codes, receipts, recaps and sign-in links.
 * WhatsApp (or SMS) to their verified phone; if that fails or there's no phone, email through AgentMail.
 */
export async function messageUser(userId: string, text: string, opts: { subject?: string } = {}): Promise<'whatsapp' | 'sms' | 'email' | 'none'> {
  const user = getUser(userId);
  if (!user) return 'none';
  if (user.phone) {
    try { await sendMessage(user.phone, text, config.MESSAGE_CHANNEL); return config.MESSAGE_CHANNEL; }
    catch (e) { console.warn(`[notify] ${config.MESSAGE_CHANNEL} to user ${userId} failed: ${(e as Error).message}`); }
  }
  return (await emailUser(userId, opts.subject ?? 'A message from kerr', text)) ? 'email' : 'none';
}

/** Email to the user themselves (reports, things kerr made for them) from kerr's AgentMail inbox. */
export async function emailUser(userId: string, subject: string, text: string): Promise<boolean> {
  const user = getUser(userId);
  const to = user?.email ?? config.OWNER_EMAIL;
  const inbox = user?.inbox_id ?? config.AGENTMAIL_OUTBOUND_INBOX_ID;
  if (!to || !inbox || !config.AGENTMAIL_API_KEY) return false;
  try {
    await agentmail().inboxes.messages.send(inbox, { to: [to], subject, text: `${text}\n\n--\nkerr, your AI assistant` });
    return true;
  } catch (e) {
    console.warn(`[notify] email to user ${userId} failed: ${(e as Error).message}`);
    return false;
  }
}
