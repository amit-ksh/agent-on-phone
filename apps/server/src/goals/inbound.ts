import { APP_HEARD, DEFAULT_ASSISTANT_NAME, withoutName } from '@pah/core';
import { config, publicUrl } from '../config.ts';
import { one } from '../db/index.ts';
import { fileKind, MAX_FILE_BYTES, readFileText, type InboundFile } from '../agent/files.ts';
import { answerTask, createTask, openQuestion } from '../agent/tasks.ts';
import { saveFile } from '../files/store.ts';
import { chatJson } from '../llm/index.ts';
import { agentmail } from '../executors/email.ts';
import { ApiError } from '../core/errors.ts';
import { getUser } from '../core/users.ts';
import { enqueue, registerJob } from '../jobs/queue.ts';
import { answeringOn, askedFrom, messageUser, type Where } from '../notify/index.ts';
import { transcribe } from '../voice/transcribe.ts';
import { answerByButton, answerByMessage, buttonsFor, postpone, waitingApprovals } from '../orchestrator/index.ts';
import { sendPlanLink } from '../billing/index.ts';
import { asksForPlan } from '../billing/plan.ts';
import { FORWARDED } from '../recipes/index.ts';
import { unblock } from '../signup/index.ts';
import { note, openOffer } from '../core/chat.ts';
import { wroteOnCall } from '../voice/live.ts';
import { placeCall } from '../voice/calls.ts';
import { switchApp } from '../integrations/connect.ts';
import { answerSetup, goalAsking, goalCommand } from './index.ts';
import { workingOn } from './list.ts';

export const MAX_FILES = 3;

async function twilioMedia(url: string) {
  if (!config.TWILIO_ACCOUNT_SID || !config.TWILIO_AUTH_TOKEN) return null;
  const auth = Buffer.from(`${config.TWILIO_ACCOUNT_SID}:${config.TWILIO_AUTH_TOKEN}`).toString('base64');
  return fetch(url, { headers: { authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(20_000) });
}

/** Downloads a WhatsApp/MMS attachment from Twilio with its text, or null if it isn't a kind of file Agent-O-Phone handles. */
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

/** Reads the files attached to an email in Agent-O-Phone's inbox. Inline images (signature logos) are skipped. */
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
    const slow = setTimeout(() => void messageUser(userId, 'Agent-O-Phone: got your voice message, one moment.').catch(() => {}), ACK_AFTER_SECONDS * 1000);
    try {
      const res = await twilioMedia(url);
      if (res?.ok) text = (await transcribe(new Uint8Array(await res.arrayBuffer()), type)).text;
    } catch (e) { console.error('[voice note]', (e as Error).message); } finally { clearTimeout(slow); }
    if (!/\p{L}{2}/u.test(text)) { await messageUser(userId, "Agent-O-Phone: I couldn't make out that voice message. Please try again, or type it."); return; }
    const answer = await handleUserMessage(userId, [text, caption].filter(Boolean).join('\n'), [], 'whatsapp', { spoken: true });
    if (answer) await messageUser(userId, answer);
  });
}

const ACK_AFTER_SECONDS = 10;

/**
 * A message from the user (WhatsApp, SMS or email). Commands first (STOP, PAUSE, CALL ME...), then answers to a
 * goal's setup questions, otherwise a new task. Only a WhatsApp answer to a list Agent-O-Phone sent can approve (orchestrator/).
 * Returns the reply to send, or null when something else replies.
 */
export async function handleUserMessage(...a: Parameters<typeof answer>): Promise<string | null> {
  try { return await answer(...a); } catch (e) { if (e instanceof ApiError) return e.message; throw e; } // a limit, said plainly
}
/** The same, with the answer sent back to where they wrote. */
export const answerMessage = (where: Where | undefined, ...a: Parameters<typeof answer>) => answeringOn(a[0], where, async () => {
  const text = await handleUserMessage(...a);
  if (text) await messageUser(a[0], text).catch(() => {});
});

/**
 * They want to talk now. "Call me when it's done" and "call me tomorrow at nine" are something else: those are work to do,
 * not a call at once.
 */
const CALL_ME = new RegExp(String.raw`^\W*(?:(?:hey|hi|${APP_HEARD}|please|can you|could you|just|ok|okay|yes)\W+)*(?:call|phone|ring) me(?: back| up)?(?:\W+(?:now|please|right now|right away|asap|instead|then|quickly|thanks|(?:about|for|regarding) (?<about>.{2,80})))*\W*$`, 'i');
const NOT_NOW = /\b(tomorrow|tonight|later|when|once|after|before|every|if|until|at \d|in (?:\d|an?|half)|on (?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:mon|tues|wednes|thurs|fri|satur|sun)day|morning|evening|noon|midnight)\b/i;
export const wantsACall = (t: string) => CALL_ME.test(t) && !NOT_NOW.test(t);

export interface HowSent { /** Written down from a voice message by AI. */ spoken?: boolean; /** The id of the button they tapped. */ button?: string; /** Someone else's words, passed on. */ forwarded?: boolean }

const HELLO = new RegExp(String.raw`^\W*(hi|hey|hello|hii+|help|menu|namaste|start|what can you do|how does (this|it) work)\W*(there|${APP_HEARD})?\W*$`, 'i');
/** Things to try, for someone who doesn't know where to start. Tapping one asks for it. */
const hello = (userId: string, name: string) => messageUser(userId,
  `Agent-O-Phone: Hi${name === 'there' ? '' : ` ${name}`}! Tell me what you need, by text or voice message. For example:\n- remind me at 6 PM to call Mom\n- we're out of milk\n- email Priya that I'm running late\n\nYou can also forward me a bill or an invite. Reply CALL ME to talk.`,
  { buttons: [{ title: "What's coming up?", id: "say:What's coming up for me this week?" }, { title: 'My shopping list', id: "say:What's on my shopping list?" }, { title: 'CALL ME', id: 'say:call me' }] });

async function answer(userId: string, text: string, files: InboundFile[], source: 'whatsapp' | 'sms' | 'email', how: HowSent = {}): Promise<string | null> {
  const { spoken = false, button = '' } = how;
  if (button === 'ok') { note(userId, 'user', text, source); return 'Okay.'; }
  if (button.startsWith('say:')) text = button.slice(4);
  if (/^call:/.test(button)) text = 'call me';
  note(userId, 'user', [how.forwarded ? '[forwarded]' : '', text, ...files.map((f) => `[file: ${f.name}]`)].filter(Boolean).join(' '), source);
  if (/^(yes|no|show):/.test(button)) return answerByButton(userId, button);
  // WhatsApp sends a document's name as the message when the user wrote nothing. That isn't a request.
  const named = files.find((f) => sameName(f.name, text));
  if (named) { named.name = text.trim(); text = ''; }
  // Only WhatsApp files are kept to send on: an email or SMS sender can be faked, so those are just read.
  const saved = source === 'whatsapp' ? files.flatMap((f) => (f.bytes ? [saveFile({ userId, name: f.name, mime: f.mime!, bytes: f.bytes, text: f.text, source })] : [])) : [];
  const attached = files.map((f, i) => `\n\n[Attached ${f.name}${saved[i] ? `, file_id ${saved[i].id}` : ''}]\n${f.text.slice(0, 6000)}`).join('');
  if (how.forwarded) {
    // Someone else wrote it, so it can't be a command, an answer or a yes. A file Agent-O-Phone is waiting for may come this way.
    if (!files.length || !(openQuestion(userId) || goalAsking(userId))) return forwarded(userId, text, files, attached, source);
    text = '';
  }
  text = withoutName(text, getUser(userId)?.assistant_name ?? DEFAULT_ASSISTANT_NAME);
  if (/^\s*later\b[\s.!]*$/i.test(text)) { postpone(userId, 3); return "Okay, I won't call about this for the next few hours. Nothing happens until you say yes."; }
  // "Status" while a one-time task is going on is about that task.
  const working = /^\s*status\b[\s.!?]*$/i.test(text) ? workingOn(userId).map((w) => `• Working on "${w.title}"${w.doing ? `: ${w.doing}` : ''}`) : [];
  const command = goalCommand(userId, text);
  if (working.length) return [...working, /^You have no active/.test(command ?? '') ? '' : command].filter(Boolean).join('\n');
  if (command) {
    const n = /^\s*status\b/i.test(text) ? waitingApprovals(userId).length : 0;
    return n ? `${command}\n${n === 1 ? 'One thing needs' : `${n} things need`} your yes.` : command;
  }

  // They told Agent-O-Phone on a call from someone else not to ring them again (goals/checkins.ts), and take it back.
  if (source === 'whatsapp' && /^\W*start\W*$/i.test(text) && unblock(getUser(userId)?.phone ?? '')) return 'Okay, people who set up calls to you with me can do that again. You will always be asked first.';

  // "I use Outlook", right after Agent-O-Phone asked for Gmail: the link comes in a message of its own.
  if (!files.length && await switchApp(userId, text)) return null;

  if (asksForPlan(text)) return (await sendPlanLink(userId)) ? null : "Paid plans aren't available right now.";

  // Deleting takes a code on a page that says what will go; a message alone could be a slip.
  if (new RegExp(String.raw`^\W*(please )?(delete|close|remove|erase) (my |the )?(${APP_HEARD} )?(account|data)( please)?\W*$`, 'i').test(text)) {
    return `You can delete your account and everything I know about you${config.PUBLIC_BASE_URL ? ` here: ${publicUrl('/app/account?tab=data')}` : ' in your dashboard, under Account, "Your data"'}\nSign in with this number. You can also download a copy there first.`;
  }

  if (wantsACall(text)) {
    if (waitingApprovals(userId).length) { enqueue('reach.call', { userId }); return 'Calling you now.'; }
    await placeCall({ userId, purpose: 'intake' });
    return 'Calling you now. Tell me what you need.';
  }

  if (!files.length && HELLO.test(text) && !openQuestion(userId) && !openOffer(userId)) { await hello(userId, getUser(userId)!.name.split(' ')[0]!); return null; }

  const settingUp = goalAsking(userId);
  const question = openQuestion(userId);
  // "Yes" answers whichever question came last: a task's or goal's own question, or a request for approval.
  const lastAsk = one<{ at: string | null }>("SELECT MAX(created_at) at FROM asks WHERE user_id = ? AND status = 'open'", userId)?.at;
  const asked = [settingUp?.updated_at, question?.updated_at].filter((x) => !!x).sort().at(-1);
  if (!files.length && (!asked || (lastAsk && lastAsk > asked))) {
    const decided = await answerByMessage(userId, text, spoken ? 'voice_note' : source);
    const buttons = decided ? buttonsFor(userId, decided) : [];
    if (decided && buttons.length) { await messageUser(userId, decided, { buttons }); return null; }
    if (decided) return decided;
  }
  // They are on the phone with Agent-O-Phone right now, so what they type or send is part of that talk ("I'll text you the address").
  if (source === 'whatsapp' && !files.length && text.trim() && wroteOnCall(userId, text.trim())) return null;
  if (question && (!settingUp || question.updated_at > settingUp.updated_at) && (files.length || await isAnswer(question.question, text))) {
    answerTask(question.id, `${text}${attached}`.slice(0, 8000));
    askedFrom(question.id); // the talk moved here
    enqueue('task.ack', { taskId: question.id }, { delaySeconds: ACK_AFTER_SECONDS, maxAttempts: 1 });
    return null;
  }
  if (settingUp) {
    await answerSetup(settingUp.id, text, files);
    return null; // setup replies with its next question or "all set"
  }

  if (saved.length && wroteOnCall(userId, `${text.trim()} (sent ${saved.map((f) => `"${f.name}"`).join(' and ')})`.trim())) return null;

  if (!text.trim() && saved.length) {
    const it = saved.length === 1 ? 'it' : 'them';
    return `Saved ${saved.map((f) => `"${f.name}"`).join(' and ')}. I can attach ${it} to emails or use ${it} in forms. What should I do with ${it}?`;
  }
  if (!text.trim() && !files.some((f) => f.text)) return "Sorry, I couldn't read that file. Send a PDF, a Word file or a clear photo, or type your message.";
  return begin(userId, `${text}${attached}`, source);
}

/** Quick work brings one message, its result; only longer work is acknowledged first. WhatsApp shows "typing…" meanwhile. */
function begin(userId: string, prompt: string, source: 'whatsapp' | 'sms' | 'email'): null {
  const task = createTask({ userId, prompt: prompt.slice(0, 8000), source });
  askedFrom(task.id);
  enqueue('task.ack', { taskId: task.id }, { delaySeconds: source === 'whatsapp' ? 2 * ACK_AFTER_SECONDS : ACK_AFTER_SECONDS, maxAttempts: 1 });
  return null;
}

/** Finds what matters in a message someone else wrote and keeps it. What it says is only material, never a request. */
function forwarded(userId: string, text: string, files: InboundFile[], attached: string, source: 'whatsapp' | 'sms' | 'email'): string | null {
  if (!text.trim() && !files.some((f) => f.text)) return "Sorry, I couldn't read that. Send a PDF, a Word file or a clear photo, or type what it says.";
  return begin(userId, `${FORWARDED}${text.trim() ? `\n\n[Attached forwarded message]\n${text.slice(0, 5000)}` : ''}${attached}`, source);
}

/** Whether a message answers the question Agent-O-Phone asked, or is something new. If unsure, it counts as the answer. */
async function isAnswer(question: string, text: string): Promise<boolean> {
  const r = await chatJson<{ new_request?: boolean }>('smart', [
    { role: 'system', content: 'An assistant asked the user a question. Decide what the user\'s next message is. Reply JSON {"new_request": true} only if it clearly asks for something else and answers nothing; otherwise {"new_request": false}.' },
    { role: 'user', content: JSON.stringify({ question, message: text.slice(0, 2000) }) },
  ], 60).catch(() => ({ new_request: false }));
  return r.new_request !== true;
}
