import { extractText } from 'unpdf';
import { config } from '../config.ts';
import { one } from '../db/index.ts';
import { createTask } from '../agent/tasks.ts';
import { enqueue } from '../jobs/queue.ts';
import { placeCall } from '../voice/calls.ts';
import { answerSetup, goalCommand, pendingReviews, type InboundFile } from './index.ts';

const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** Downloads a WhatsApp/MMS attachment from Twilio and returns its text (PDF or plain text), or null. */
export async function readTwilioMedia(url: string, contentType: string, name: string): Promise<InboundFile | null> {
  if (!config.TWILIO_ACCOUNT_SID || !config.TWILIO_AUTH_TOKEN) return null;
  const auth = Buffer.from(`${config.TWILIO_ACCOUNT_SID}:${config.TWILIO_AUTH_TOKEN}`).toString('base64');
  const res = await fetch(url, { headers: { authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return null;
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > MAX_FILE_BYTES) return null;
  if (contentType === 'application/pdf') {
    const { text } = await extractText(buf, { mergePages: true });
    return { name, text: text.trim() };
  }
  if (contentType.startsWith('text/')) return { name, text: new TextDecoder().decode(buf).trim() };
  return null;
}

/**
 * A message from the user (WhatsApp, SMS or email). Commands first (STOP, PAUSE, CALL ME...), then answers to a
 * goal's setup questions, otherwise a new task. Messages never approve anything: approving needs a call.
 * Returns the reply to send, or null when something else already replied.
 */
export async function handleUserMessage(userId: string, text: string, files: InboundFile[], source: 'whatsapp' | 'sms' | 'email'): Promise<string | null> {
  const command = goalCommand(userId, text);
  if (command) return command;

  if (/^\s*call me\b/i.test(text)) {
    if (pendingReviews(userId).length) { enqueue('goal.review', { userId }); return 'Calling you now to go through what is waiting.'; }
    const waiting = one<{ id: string }>("SELECT id FROM approvals WHERE user_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1", userId);
    if (waiting) { enqueue('approval.call', { approvalId: waiting.id, attempt: 1 }); return 'Calling you now.'; }
    await placeCall({ userId, purpose: 'intake' });
    return 'Calling you now. Tell me what you need.';
  }

  const settingUp = one<{ id: string }>("SELECT id FROM goals WHERE user_id = ? AND status = 'setting_up' AND last_asked IS NOT NULL ORDER BY created_at DESC LIMIT 1", userId);
  if (settingUp) {
    await answerSetup(settingUp.id, text, files);
    return null; // setup replies with its next question or "all set"
  }

  const attached = files.map((f) => `\n\n[Attached ${f.name}]\n${f.text.slice(0, 6000)}`).join('');
  if (!text.trim() && !attached) return "Sorry, I couldn't read that file. Send a PDF or text file, or type your message.";
  createTask({ userId, prompt: `${text}${attached}`.slice(0, 8000), source, deliver: 'call' });
  return "Got it, I'm on it. I'll call you when it's ready or if I need a decision.";
}
