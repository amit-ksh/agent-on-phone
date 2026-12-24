import { DEFAULT_ASSISTANT_NAME, withoutName } from '@pah/core';
import { config } from '../config.ts';
import { one } from '../db/index.ts';
import { fileKind, MAX_FILE_BYTES, readFileText, type InboundFile } from '../agent/files.ts';
import { answerTask, createTask, openQuestion } from '../agent/tasks.ts';
import { saveFile } from '../files/store.ts';
import { chatJson } from '../llm/index.ts';
import { agentmail } from '../executors/email.ts';
import { ApiError } from '../core/errors.ts';
import { getUser } from '../core/users.ts';
import { enqueue, registerJob } from '../jobs/queue.ts';
import { messageUser } from '../notify/index.ts';
import { transcribe } from '../voice/transcribe.ts';
import { answerByMessage, postpone, waitingApprovals } from '../orchestrator/index.ts';
import { placeCall } from '../voice/calls.ts';
import { answerSetup, goalCommand } from './index.ts';

export const MAX_FILES = 3;

async function twilioMedia(url: string) {
  if (!config.TWILIO_ACCOUNT_SID || !config.TWILIO_AUTH_TOKEN) return null;
  const auth = Buffer.from(`${config.TWILIO_ACCOUNT_SID}:${config.TWILIO_AUTH_TOKEN}`).toString('base64');
  return fetch(url, { headers: { authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(20_000) });
}

/** Downloads a WhatsApp/MMS attachment from Twilio with its text, or null if it isn't a kind of file kerr handles. */
export async function readTwilioMedia(url: string, contentType: string, name: string): Promise<InboundFile | null> {
  const res = await twilioMedia(url);
  if (!res?.ok) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!bytes.byteLength || bytes.byteLength > MAX_FILE_BYTES) return null;
  // WhatsApp documents keep their name here; photos have none.
  const given = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(res.headers.get('content-disposition') ?? '')?.[1];
  const kind = fileKind(given ? safeDecode(given) : name, contentType);
  if (!kind) return null;
  const read = await readFileText(bytes, kind.name, contentType).catch(() => null);
  return { name: kind.name, text: read?.text ?? '', bytes, mime: kind.mime };
}

/** File names arrive URL-encoded, with spaces as "+". */
export const safeDecode = (s: string) => { const t = s.replace(/\+/g, ' '); try { return decodeURIComponent(t); } catch { return t; } };
const sameName = (a: string, b: string) => a.replace(/[\s+]+/g, ' ').trim().toLowerCase() === b.replace(/[\s+]+/g, ' ').trim().toLowerCase();

export interface EmailAttachment { attachment_id: string; filename?: string; content_type?: string; size?: number; content_disposition?: string }

/** Reads the files attached to an email in kerr's inbox. Inline images (signature logos) are skipped. */
export async function readEmailFiles(inboxId: string, messageId: string, attachments: EmailAttachment[]): Promise<InboundFile[]> {
  const files: InboundFile[] = [];
  for (const a of attachments.filter((x) => x.content_disposition !== 'inline' && (x.size ?? 0) <= MAX_FILE_BYTES).slice(0, MAX_FILES)) {
    try {
      const { downloadUrl } = await agentmail().inboxes.messages.getAttachment(inboxId, messageId, a.attachment_id);
      const res = await fetch(downloadUrl, { signal: AbortSignal.timeout(20_000) });
      const f = res.ok ? await readFileText(new Uint8Array(await res.arrayBuffer()), a.filename ?? 'attachment', a.content_type ?? '') : null;
      if (f) files.push(f);
    } catch (e) {
      console.error('[email attachment]', (e as Error).message);
    }
  }
  return files;
}

/** A WhatsApp voice message: written down in the background (it can take a few seconds), then handled like a typed one. */
export function registerVoiceNoteJobs() {
  registerJob('voice.note', async ({ userId, url, type, caption }: { userId: string; url: string; type: string; caption: string }) => {
    let text = '';
    const slow = setTimeout(() => void messageUser(userId, 'kerr: got your voice message, one moment.').catch(() => {}), ACK_AFTER_SECONDS * 1000);
    try {
      const res = await twilioMedia(url);
      if (res?.ok) text = (await transcribe(new Uint8Array(await res.arrayBuffer()), type)).text;
    } catch (e) { console.error('[voice note]', (e as Error).message); } finally { clearTimeout(slow); }
    if (!/\p{L}{2}/u.test(text)) { await messageUser(userId, "kerr: I couldn't make out that voice message. Please try again, or type it."); return; }
    const answer = await handleUserMessage(userId, [text, caption].filter(Boolean).join('\n'), [], 'whatsapp', true);
    if (answer) await messageUser(userId, answer);
  });
}

const ACK_AFTER_SECONDS = 10;

/**
 * A message from the user (WhatsApp, SMS or email). Commands first (STOP, PAUSE, CALL ME...), then answers to a
 * goal's setup questions, otherwise a new task. Only a WhatsApp answer to a list kerr sent can approve (orchestrator/).
 * Returns the reply to send, or null when something else replies.
 */
export async function handleUserMessage(...a: Parameters<typeof answer>): Promise<string | null> {
  try { return await answer(...a); } catch (e) { if (e instanceof ApiError) return e.message; throw e; } // a limit, said plainly
}

async function answer(userId: string, text: string, files: InboundFile[], source: 'whatsapp' | 'sms' | 'email', spoken = false): Promise<string | null> {
  // WhatsApp sends a document's name as the message when the user wrote nothing. That isn't a request.
  const named = files.find((f) => sameName(f.name, text));
  if (named) { named.name = text.trim(); text = ''; }
  // Only WhatsApp files are kept to send on: an email or SMS sender can be faked, so those are just read.
  const saved = source === 'whatsapp' ? files.flatMap((f) => (f.bytes ? [saveFile({ userId, name: f.name, mime: f.mime!, bytes: f.bytes, text: f.text, source })] : [])) : [];
  text = withoutName(text, getUser(userId)?.assistant_name ?? DEFAULT_ASSISTANT_NAME);
  if (/^\s*later\b[\s.!]*$/i.test(text)) { postpone(userId, 3); return "Okay, I won't call about this for the next few hours. Nothing happens until you say yes."; }
  const command = goalCommand(userId, text);
  if (command) {
    const n = /^\s*status\b/i.test(text) ? waitingApprovals(userId).length : 0;
    return n ? `${command}\n${n === 1 ? 'One thing needs' : `${n} things need`} your yes.` : command;
  }

  if (/^\s*call me\b/i.test(text)) {
    if (waitingApprovals(userId).length) { enqueue('reach.call', { userId }); return 'Calling you now.'; }
    await placeCall({ userId, purpose: 'intake' });
    return 'Calling you now. Tell me what you need.';
  }

  const settingUp = one<{ id: string; updated_at: string }>("SELECT id, updated_at FROM goals WHERE user_id = ? AND status = 'setting_up' AND last_asked IS NOT NULL ORDER BY created_at DESC LIMIT 1", userId);
  const question = openQuestion(userId);
  // "Yes" answers whichever question came last: a task's or goal's own question, or a request for approval.
  const lastAsk = one<{ at: string | null }>("SELECT MAX(created_at) at FROM asks WHERE user_id = ? AND status = 'open'", userId)?.at;
  const asked = [settingUp?.updated_at, question?.updated_at].filter((x) => !!x).sort().at(-1);
  if (!files.length && (!asked || (lastAsk && lastAsk > asked))) {
    const decided = await answerByMessage(userId, text, spoken ? 'voice_note' : source);
    if (decided) return decided;
  }
  const attached = files.map((f, i) => `\n\n[Attached ${f.name}${saved[i] ? `, file_id ${saved[i].id}` : ''}]\n${f.text.slice(0, 6000)}`).join('');
  if (question && (!settingUp || question.updated_at > settingUp.updated_at) && (files.length || await isAnswer(question.question, text))) {
    answerTask(question.id, `${text}${attached}`.slice(0, 8000));
    enqueue('task.ack', { taskId: question.id }, { delaySeconds: ACK_AFTER_SECONDS, maxAttempts: 1 });
    return null;
  }
  if (settingUp) {
    await answerSetup(settingUp.id, text, files);
    return null; // setup replies with its next question or "all set"
  }

  if (!text.trim() && saved.length) {
    const it = saved.length === 1 ? 'it' : 'them';
    return `Saved ${saved.map((f) => `"${f.name}"`).join(' and ')}. I can attach ${it} to emails or use ${it} in forms. What should I do with ${it}?`;
  }
  if (!text.trim() && !files.some((f) => f.text)) return "Sorry, I couldn't read that file. Send a PDF, a Word file or a clear photo, or type your message.";
  const task = createTask({ userId, prompt: `${text}${attached}`.slice(0, 8000), source });
  // Quick work brings one message, its result; only longer work is acknowledged first.
  enqueue('task.ack', { taskId: task.id }, { delaySeconds: ACK_AFTER_SECONDS, maxAttempts: 1 });
  return null;
}

/** Whether a message answers the question kerr asked, or is something new. If unsure, it counts as the answer. */
async function isAnswer(question: string, text: string): Promise<boolean> {
  const r = await chatJson<{ new_request?: boolean }>('smart', [
    { role: 'system', content: 'An assistant asked the user a question. Decide what the user\'s next message is. Reply JSON {"new_request": true} only if it clearly asks for something else and answers nothing; otherwise {"new_request": false}.' },
    { role: 'user', content: JSON.stringify({ question, message: text.slice(0, 2000) }) },
  ], 60).catch(() => ({ new_request: false }));
  return r.new_request !== true;
}
