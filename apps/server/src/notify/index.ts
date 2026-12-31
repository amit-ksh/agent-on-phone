import { AsyncLocalStorage } from 'node:async_hooks';
import { DEFAULT_ASSISTANT_NAME } from '@pah/core';
import { config, publicUrl } from '../config.ts';
import { one, run } from '../db/index.ts';
import { getUser, type User } from '../core/users.ts';
import { agentmail } from '../executors/email.ts';
import { BUTTON_BODY, sendButtons, sendMessage, sendTemplate, twilioClient, type Button } from '../voice/twilio.ts';
import { note } from '../core/chat.ts';
import { localize } from '../core/language.ts';
import { channelOf, claimNudge, holdMessage, mustNudge, whatsAppOpen } from './whatsapp.ts';

/**
 * Where someone wrote from, so the answer comes back there: a text gets a text, an email gets a reply in the same
 * conversation. Everything else goes to their usual channel. A yes is still only asked for where it counts.
 */
export type Where = { by: 'sms' } | { by: 'email'; inbox: string; message: string };
const here = new AsyncLocalStorage<{ userId: string; where?: Where }>();
/** Everything sent to this user while `work` runs goes back to where they wrote. */
export const answeringOn = <T>(userId: string, where: Where | undefined, work: () => Promise<T>) => here.run({ userId, where }, work);

const WHERE_DAYS = 30;
/** Remembers where a task was asked for, or where the talk about it moved; its answer can take a while. Removed by jobs/housekeeping.ts. */
export function askedFrom(taskId: string) {
  const where = here.getStore()?.where;
  if (!where) run('DELETE FROM kv WHERE key = ?', `asked-from:${taskId}`);
  else run('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)', `asked-from:${taskId}`, JSON.stringify({ ...where, expires: Date.now() + WHERE_DAYS * 86_400_000 }));
}
export function whereAsked(taskId?: string | null): Where | undefined {
  const v = taskId ? one<{ value: string }>('SELECT value FROM kv WHERE key = ?', `asked-from:${taskId}`)?.value : undefined;
  return v ? JSON.parse(v) as Where : undefined;
}

/** What to call the message channel in speech and copy ("I've sent it to your WhatsApp"). */
export const channelName = (userId?: string) => (channelOf(userId) === 'whatsapp' ? 'WhatsApp' : 'text messages');

/**
 * Short message to the user: codes, receipts, recaps and sign-in links.
 * WhatsApp (or SMS) to their verified phone; if that fails or there's no phone, email through AgentMail.
 * Failures Twilio reports later arrive at /sms/status and are emailed by `messageFailed`.
 */
export async function messageUser(userId: string, text: string, opts: { subject?: string; /** Up to three things to tap instead of typing. */ buttons?: Button[]; /** What it is about: the answer goes where that was asked. */ taskId?: string | null; /** Where a yes can be given, wherever they wrote. */ usual?: boolean } = {}): Promise<'whatsapp' | 'sms' | 'email' | 'none'> {
  const user = getUser(userId);
  if (!user) return 'none';
  // Messages are written as "Agent-O-Phone: …"; the user sees the name they chose.
  const [, own = '', rest = text] = /^(Agent-O-Phone: ?)([\s\S]*)$/.exec(text) ?? [];
  const said = await localize(rest, user.language), now = here.getStore();
  text = `${own.replace('Agent-O-Phone', user.assistant_name)}${said}`;
  const where = opts.usual ? undefined : opts.taskId ? whereAsked(opts.taskId) : now?.userId === userId ? now.where : undefined;
  if (where && await answerThere(user, where, where.by === 'sms' ? text : said)) { note(userId, 'assistant', rest, where.by); return where.by; }
  if (user.phone) {
    const report = statusUrl(userId);
    if (mustNudge(userId) && await nudge(userId, 'update')) { holdMessage(userId, text); return 'whatsapp'; }
    const channel = channelOf(userId);
    try {
      // Buttons only work in an open WhatsApp chat. Without them the words still say how to answer.
      const tapped = opts.buttons?.length && text.length <= BUTTON_BODY && whatsAppOpen(userId)
        && await sendButtons(user.phone, text, opts.buttons, report).then(() => true, (e) => { console.warn(`[notify] buttons failed: ${(e as Error).message}`); return false; });
      if (!tapped) await sendMessage(user.phone, text, channel, report);
      note(userId, 'assistant', rest, channel); // in English, the way Agent-O-Phone wrote it
      return channel;
    } catch (e) { console.warn(`[notify] ${channel} to user ${userId} failed: ${(e as Error).message}`); }
  }
  if (!(await emailUser(userId, opts.subject ?? 'A message from Agent-O-Phone', text))) return 'none';
  note(userId, 'assistant', rest, 'email');
  return 'email';
}

/** The answer goes only to their own number or address, whoever the message really came from. */
async function answerThere(user: User, where: Where, text: string): Promise<boolean> {
  try {
    if (where.by === 'sms') { if (!user.phone) return false; await sendMessage(user.phone, text, 'sms', statusUrl(user.id)); return true; }
    if (!user.email || !config.AGENTMAIL_API_KEY) return false;
    await agentmail().inboxes.messages.reply(where.inbox, where.message, { to: [user.email], text: `${text.trim().replace(/^\p{Ll}/u, (c) => c.toUpperCase())}\n\n--\n${user.assistant_name}, your AI assistant` });
    return true;
  } catch (e) { console.warn(`[notify] answer by ${where.by} to user ${user.id} failed: ${(e as Error).message}`); return false; }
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
    if (await use.email(userId, `Agent-O-Phone couldn't reach you on ${channelName(userId)}`, await use.body(sid))) return true;
    throw new Error('email not sent');
  } catch (e) {
    console.warn(`[notify] fallback email for user ${userId} failed: ${(e as Error).message}`);
    run('DELETE FROM kv WHERE key = ?', `undelivered:${sid}`);
    return false;
  }
}

/** Email to the user themselves (reports, things Agent-O-Phone made for them) from Agent-O-Phone's AgentMail inbox. */
export async function emailUser(userId: string, subject: string, text: string): Promise<boolean> {
  const user = getUser(userId);
  const to = user?.email; // only ever their own address: never fall back to anyone else's
  const inbox = user?.inbox_id ?? config.AGENTMAIL_OUTBOUND_INBOX_ID;
  if (!to || !inbox || !config.AGENTMAIL_API_KEY) return false;
  try {
    await agentmail().inboxes.messages.send(inbox, { to: [to], subject, text: `${text}\n\n--\n${user!.assistant_name}, your AI assistant` });
    return true;
  } catch (e) {
    console.warn(`[notify] email to user ${userId} failed: ${(e as Error).message}`);
    return false;
  }
}
