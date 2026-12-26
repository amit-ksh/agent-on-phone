import { DEFAULT_ASSISTANT_NAME } from '@pah/core';
import { config, publicUrl } from '../config.ts';
import { run } from '../db/index.ts';
import { getUser, type User } from '../core/users.ts';
import { agentmail } from '../executors/email.ts';
import { BUTTON_BODY, sendButtons, sendMessage, sendTemplate, twilioClient, type Button } from '../voice/twilio.ts';
import { note } from '../core/chat.ts';
import { localize } from '../core/language.ts';
import { channelOf, claimNudge, holdMessage, mustNudge, whatsAppOpen } from './whatsapp.ts';

/** What to call the message channel in speech and copy ("I've sent it to your WhatsApp"). */
export const channelName = (userId?: string) => (channelOf(userId) === 'whatsapp' ? 'WhatsApp' : 'text messages');

/**
 * Short message to the user: codes, receipts, recaps and sign-in links.
 * WhatsApp (or SMS) to their verified phone; if that fails or there's no phone, email through AgentMail.
 * Failures Twilio reports later arrive at /sms/status and are emailed by `messageFailed`.
 */
export async function messageUser(userId: string, text: string, opts: { subject?: string; /** Up to three things to tap instead of typing. */ buttons?: Button[] } = {}): Promise<'whatsapp' | 'sms' | 'email' | 'none'> {
  const user = getUser(userId);
  if (!user) return 'none';
  // Messages are written as "kerr: …"; the user sees the name they chose.
  const [, own = '', rest = text] = /^(kerr: ?)([\s\S]*)$/.exec(text) ?? [];
  text = `${own.replace('kerr', user.assistant_name)}${await localize(rest, user.language)}`;
  if (user.phone) {
    const report = statusUrl(userId);
    if (mustNudge(userId) && await nudge(userId, 'update')) { holdMessage(userId, text); return 'whatsapp'; }
    const channel = channelOf(userId);
    try {
      // Buttons only work in an open WhatsApp chat. Without them the words still say how to answer.
      const tapped = opts.buttons?.length && text.length <= BUTTON_BODY && whatsAppOpen(userId)
        && await sendButtons(user.phone, text, opts.buttons, report).then(() => true, (e) => { console.warn(`[notify] buttons failed: ${(e as Error).message}`); return false; });
      if (!tapped) await sendMessage(user.phone, text, channel, report);
      note(userId, 'kerr', rest, channel); // in English, the way kerr wrote it
      return channel;
    } catch (e) { console.warn(`[notify] ${channel} to user ${userId} failed: ${(e as Error).message}`); }
  }
  if (!(await emailUser(userId, opts.subject ?? 'A message from kerr', text))) return 'none';
  note(userId, 'kerr', rest, 'email');
  return 'email';
}

/** The last message to someone whose account was just deleted. There is no account left to look up or keep it in. */
export async function sayGoodbye(user: User) {
  if (!user.phone) return;
  const text = await localize('Your account and everything I knew about you are deleted. If you ever want to start again, just say hi.', user.language);
  await sendMessage(user.phone, text, user.channel ?? config.MESSAGE_CHANNEL).catch((e) => console.warn(`[notify] goodbye failed: ${(e as Error).message}`));
}

const statusUrl = (userId: string) => (config.PUBLIC_BASE_URL ? publicUrl(`/sms/status?user=${encodeURIComponent(userId)}`) : undefined);

/** Tells the user there is something to see, without saying what, when free-form messages can't be sent. */
export async function nudge(userId: string, about: 'ask' | 'update'): Promise<boolean> {
  const user = getUser(userId)!;
  if (!claimNudge(userId)) return true; // they already have one
  const template = (about === 'ask' ? config.TWILIO_TEMPLATE_ASK : undefined) ?? config.TWILIO_TEMPLATE_UPDATE!;
  try { await sendTemplate(user.phone!, template, { 1: user.name === 'there' ? 'there' : user.name.split(' ')[0]!, 2: user.assistant_name }, statusUrl(userId)); return true; }
  catch (e) { console.warn(`[notify] template to user ${userId} failed: ${(e as Error).message}`); run('DELETE FROM kv WHERE key = ?', `wa-nudge:${userId}`); return false; }
}

/** A code for the user's phone only: no email fallback, because an agent may be able to read the user's email. */
export async function codeToPhone(userId: string, text: string, code?: string): Promise<void> {
  if (code && channelOf(userId) === 'whatsapp' && config.TWILIO_TEMPLATE_CODE && !whatsAppOpen(userId)) { await sendTemplate(getUser(userId)!.phone!, config.TWILIO_TEMPLATE_CODE, { 1: code }); return; }
  await sendMessage(getUser(userId)!.phone!, text, channelOf(userId));
}

const io = { body: async (sid: string) => (await twilioClient().messages(sid).fetch()).body, email: emailUser };

/** Emails a message that never arrived. Twilio may report the same failure more than once, so each is sent once. */
export async function messageFailed(userId: string, sid: string, use: typeof io = io): Promise<boolean> {
  if (!sid || !getUser(userId)) return false;
  if (run('INSERT OR IGNORE INTO kv (key, value) VALUES (?, ?)', `undelivered:${sid}`, userId).changes !== 1) return false;
  try {
    // The text is read back from Twilio, so codes and sign-in links are never stored here.
    if (await use.email(userId, `kerr couldn't reach you on ${channelName(userId)}`, await use.body(sid))) return true;
    throw new Error('email not sent');
  } catch (e) {
    console.warn(`[notify] fallback email for user ${userId} failed: ${(e as Error).message}`);
    run('DELETE FROM kv WHERE key = ?', `undelivered:${sid}`);
    return false;
  }
}

/** Email to the user themselves (reports, things kerr made for them) from kerr's AgentMail inbox. */
export async function emailUser(userId: string, subject: string, text: string): Promise<boolean> {
  const user = getUser(userId);
  const to = user?.email; // only ever their own address: never fall back to anyone else's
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
