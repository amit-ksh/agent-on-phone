import type { WebSocket } from 'ws';
import { withoutName } from '@pah/core';
import { chatJson, type Msg } from '../llm/index.ts';
import { createTask, getTask } from '../agent/tasks.ts';
import { checkSmsCode, decide, effectiveAction, getApproval, sendApprovalCode, setStatus, type ApprovalRow } from '../approvals/engine.ts';
import { callLanguage, LANGUAGES, localize } from '../core/language.ts';
import { ApiError } from '../core/errors.ts';
import { getUser, type User } from '../core/users.ts';
import { one } from '../db/index.ts';
import { enqueue } from '../jobs/queue.ts';
import { appendTranscript, getCall, redeemRelayPass, updateCall, type CallRow } from './calls.ts';
import { handleBusinessCall } from './business.ts';
import { handleSignupCall } from './signup.ts';
import { messageText, readAloud } from './speech.ts';
import { afterMissedCall, waitingApprovals } from '../orchestrator/index.ts';
import { explain, prepareSummary, spokenSummary, whatChanged } from '../orchestrator/summary.ts';
import { editByInstruction } from '../approvals/edit.ts';
import { channelName } from '../notify/index.ts';
import { offerConnect } from '../integrations/connect.ts';
import { APP_CATALOGUE, appName } from '../integrations/apps.ts';

/**
 * One ConversationRelay WebSocket = one live call. Twilio sends text (STT) and DTMF; we reply with text (TTS).
 * The approval flow is a deterministic state machine; the LLM only classifies what the caller said and rewrites edits.
 * That keeps consent out of the model's hands: only explicit "approve"/1 (+ SMS code for high risk) can approve.
 */
type State = 'intake' | 'confirm_time' | 'preparing' | 'decision' | 'edit_collect' | 'sms_code' | 'report' | 'test' | 'done';

const APP_IDS = APP_CATALOGUE.map((a) => a.toolkit);

type Intent = { intent: 'yes' | 'no' | 'not_now' | 'approve' | 'edit' | 'cancel' | 'details' | 'read' | 'question' | 'code' | 'unclear'; code?: string; edit_instruction?: string; answer?: string };

const quick: [RegExp, Intent['intent']][] = [
  [/^\s*(approve|approved|i approve|yes,? approve|go ahead and approve)\b/i, 'approve'],
  [/^\s*(अप्रूव|एप्रूव|अप्रूवड|मंज़ूर|मंजूर|அப்ரூவ்|అప్రూవ్)(?![\p{L}\p{M}])/iu, 'approve'],
  [/^\s*(कैंसल|कैंसिल|रद्द|கேன்சல்|క్యాన్సిల్)(?![\p{L}\p{M}])/iu, 'cancel'],
  [/^\s*(cancel|don'?t|do not|stop|no,? cancel|skip|skip it)\b/i, 'cancel'],
  [/^\s*(not now|later|call me later|busy)\b/i, 'not_now'],
  [/^\s*((please )?read (it|the|all|everything)|keep (reading|going)|continue|go on)\b/i, 'read'],
  [/^\s*(details|more details|tell me more|what is (it|this)|explain)\b/i, 'details'],
  [/^\s*(yes|yeah|yep|sure|okay|ok|go ahead)\W*$/i, 'yes'],
];

export function handleRelaySocket(ws: WebSocket) {
  let call: CallRow | undefined;
  let elsewhere = false; // a call to a business or from someone new, handled in business.ts or signup.ts
  let user: User | undefined;
  let state: State = 'done';
  let unclear = 0;
  let digits = '';
  let readFrom = 0; // how far "read it" has got through the current message
  const history: Msg[] = [];

  let lang = 'en';
  let line: Promise<void> = Promise.resolve();
  const speak = (text: string, last: boolean) => {
    if (ws.readyState !== ws.OPEN) return;
    ws.send(JSON.stringify({ type: 'text', token: text, last }));
    if (call) appendTranscript(call.id, 'assistant', text);
  };
  /** Says a line in the user's language. Lines are translated one after another, so they stay in order. */
  const say = (text: string, last = true) => {
    if (lang === 'en') { speak(text, last); return; }
    line = line.then(async () => speak(await localize(text, lang, { spoken: true, timeoutMs: 5000 }), last));
  };
  const end = (outcome: string, after?: string) => {
    if (after) say(after);
    state = 'done';
    if (call) updateCall(call.id, { outcome });
    // give TTS time to finish before ending the session
    void line.then(() => setTimeout(() => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ type: 'end', handoffData: JSON.stringify({ outcome }) })), after ? (lang === 'en' ? 4500 : 7000) : 200));
  };

  // Review calls (goals) go through several approvals in one call; `current` is the one being discussed.
  let review: string[] | undefined;
  let current: string | undefined;
  let reviewed = { approved: 0, skipped: 0 };
  const approval = () => (current ? getApproval(current) : call?.approval_id ? getApproval(call.approval_id) : undefined);

  /** Reads the next item of a review call, or wraps up when there are none left. */
  async function presentNext(): Promise<void> {
    current = review?.shift();
    const a = current ? getApproval(current) : undefined;
    if (!a || !['pending', 'calling'].includes(a.status)) {
      if (current) return presentNext();
      return end('review_done', `That's everything: ${reviewed.approved} approved, ${reviewed.skipped} skipped. I'll send you a recap. Goodbye!`);
    }
    setStatus(a.id, 'calling');
    const after = review?.[0] ? getApproval(review[0]) : undefined;
    if (after) prepareSummary(effectiveAction(after));
    return present(a);
  }

  /** Reads out one approval. Nothing said before the summary is ready can count as a decision about it. */
  async function present(a: ApprovalRow, before = ''): Promise<void> {
    state = 'preparing';
    unclear = 0;
    readFrom = 0;
    const text = await spokenSummary(a, effectiveAction(a), agentName(a.agent_id), reviewed.approved + reviewed.skipped > 0);
    state = 'decision';
    say(before + text);
  }

  /** "Tell me more" is a short explanation, never a list of fields. */
  async function details(a: ApprovalRow) {
    const action = effectiveAction(a);
    return say(`${await explain(action)} ${messageText(action) ? 'Say "read it" for the full message, or approve, edit or cancel.' : 'Approve, edit or cancel?'}`);
  }

  /** "Read it" reads the whole message in parts, only because the user asked. */
  async function readOut(a: ApprovalRow) {
    const text = messageText(effectiveAction(a));
    if (!text) return details(a);
    const { part, next } = readAloud(text, readFrom);
    const lead = readFrom ? '' : 'The message says: ';
    readFrom = next ?? 0;
    return say(`${lead}${part} ${next === null ? "That's the whole message. Say approve, edit or cancel." : 'Say "keep reading" for more, or say approve, edit or cancel.'}`);
  }

  /** After one decision: a review call moves on to the next item; a single approval call ends. */
  function finishItem(outcome: 'approved' | 'cancelled', closing: string) {
    if (!review) return end(outcome, closing);
    reviewed[outcome === 'approved' ? 'approved' : 'skipped']++;
    say(outcome === 'approved' ? 'Approved.' : 'Skipped.', false);
    return presentNext();
  }

  async function classify(text: string): Promise<Intent> {
    for (const [re, intent] of quick) if (re.test(text)) return { intent };
    const digitsSpoken = text.replace(/\D/g, '');
    if (state === 'sms_code' && digitsSpoken.length === 6) return { intent: 'code', code: digitsSpoken };
    const a = approval();
    const ctx = a ? `Pending action (structured, trusted): ${JSON.stringify(effectiveAction(a))}` : '';
    return chatJson<Intent>('fast', [
      { role: 'system', content: `Classify what a caller said during a phone approval call. Current step: ${state}. ${ctx}
Return JSON {"intent": one of yes|no|not_now|approve|edit|cancel|details|read|question|code|unclear, "code": six digits if they read a code, "edit_instruction": the requested change if intent is edit, "answer": a one-sentence spoken answer if intent is question, using only the structured action}.
"details" when they want to know more; "read" only when they ask for the full message to be read out or continued.
"approve" only when they clearly approve. If they ask to change something, intent is edit. Never invent consent. They may speak any language; write edit_instruction and answer in English.` },
      { role: 'user', content: text },
    ], 200);
  }

  async function onPrompt(text: string) {
    if (call) appendTranscript(call.id, 'user', text);
    // "Aria, approve" means "approve". A bare leading name is only dropped where an answer is expected, not in a new task.
    if (user) text = withoutName(text, user.assistant_name, state !== 'intake');
    if (state === 'intake') return intakeTurn(text);
    const i = await classify(text);
    return route(i);
  }

  async function route(i: Intent) {
    const a = approval();
    switch (state) {
      case 'test':
        if (i.intent === 'approve' || i.intent === 'yes') return end('test_passed', "Perfect, that worked. You're all set. Save this number so you recognise my calls. Goodbye!");
        return say('Say approve, or press 1.');
      case 'report': {
        const task = call?.task_id ? getTask(call.task_id) : undefined;
        const result = task?.result_json ? (JSON.parse(task.result_json) as { spoken?: string }) : {};
        if (i.intent === 'yes' || i.intent === 'details' || i.intent === 'read') return end('report_delivered', `${result.spoken ?? 'The task is done.'} Goodbye!`);
        enqueue('report.message', { taskId: call!.task_id });
        return end('rescheduled', `No problem, I'll send the update to your ${channelName(user?.id)} instead. Goodbye!`);
      }
      case 'confirm_time':
        if (review && (i.intent === 'not_now' || i.intent === 'no' || i.intent === 'cancel')) {
          return end('not_now', `No problem. I'll put it in your ${channelName(user?.id)} so you can answer when it suits you. Goodbye!`);
        }
        if (review) return presentNext();
        if (i.intent === 'not_now' || i.intent === 'no' || i.intent === 'cancel') {
          return end('not_now', `No problem. I'll put it in your ${channelName(user?.id)} so you can answer when it suits you. Goodbye!`);
        }
        return present(a!);
      case 'decision':
        if (i.intent === 'approve') return approve();
        if (i.intent === 'cancel') { await decide(a!.id, 'cancel', ['voice']); return finishItem('cancelled', "Okay, I've cancelled it. Nothing was sent. Goodbye!"); }
        if (i.intent === 'details') return details(a!);
        if (i.intent === 'read') return readOut(a!);
        if (i.intent === 'question' && i.answer) return say(`${i.answer} Say approve, edit or cancel.`);
        if (i.intent === 'edit') {
          if (i.edit_instruction) return applyVoiceEdit(i.edit_instruction);
          state = 'edit_collect';
          return say('Sure. What should I change?');
        }
        if (i.intent === 'not_now') { state = 'confirm_time'; return route(i); }
        return onUnclear();
      case 'edit_collect':
        return applyVoiceEdit(i.edit_instruction ?? lastUserText());
      case 'sms_code':
        if (i.intent === 'code' && i.code) return verifyCode(i.code);
        if (i.intent === 'cancel') { await decide(a!.id, 'cancel', ['voice']); return finishItem('cancelled', "Okay, cancelled. Nothing was done. Goodbye!"); }
        return say('Please read me the six-digit code I sent you, or type it on the keypad. If it hasn\'t arrived, check your email too.');
      default:
        return;
    }
  }

  const lastUserText = () => {
    const t = call ? (JSON.parse(getCall(call.id)!.transcript_json) as { role: string; text: string }[]) : [];
    return [...t].reverse().find((m) => m.role === 'user')?.text ?? '';
  };

  function agentName(agentId: string | null | undefined) {
    return agentId ? one<{ name: string }>('SELECT name FROM agents WHERE id = ?', agentId)?.name : undefined;
  }

  async function onUnclear() {
    unclear++;
    if (unclear >= 3 && review) return end('unclear', "Sorry, I'm having trouble hearing you. I'll message you the rest instead. Nothing happens until you approve. Goodbye!");
    if (unclear >= 3) {
      return end('unclear', "Sorry, I'm having trouble hearing you. I'll message you instead. Nothing will happen until you approve. Goodbye!");
    }
    return say(unclear === 2 ? 'Sorry, I didn\'t catch that. Press 1 to approve, 2 to edit, or 3 to cancel.' : 'Sorry, could you say approve, edit or cancel?');
  }

  async function approve() {
    const a = approval()!;
    if (a.tier === 'high') {
      await sendApprovalCode(a.id);
      state = 'sms_code';
      digits = '';
      return say(`Thanks. I've sent a six-digit code to your ${channelName(user?.id)}. Please read it to me.`);
    }
    await decide(a.id, 'approve', ['voice']);
    return finishItem('approved', `Approved. I'll take care of it now and send a recap to your ${channelName(user?.id)}. Goodbye!`);
  }

  async function verifyCode(code: string) {
    const a = approval()!;
    const r = checkSmsCode(a.id, code);
    if (r === 'ok') { await decide(a.id, 'approve', ['voice', 'sms']); return finishItem('approved', "Code confirmed. It's approved, and I'll send you a recap. Goodbye!"); }
    if (r === 'wrong') { digits = ''; return say("That code doesn't match. Please try again."); }
    if (r === 'expired') { await sendApprovalCode(a.id); digits = ''; return say("That code expired, so I've sent a new one. Please read it to me."); }
    return end('code_locked', "That's too many wrong codes, so I haven't approved anything. You can try again from the dashboard. Goodbye!");
  }

  async function applyVoiceEdit(instruction: string) {
    const a = approval()!;
    say('One moment while I update that.', true);
    try {
      const before = effectiveAction(a);
      const updated = await editByInstruction(a.id, instruction, 'voice');
      return await present(updated, `${whatChanged(before, effectiveAction(updated))} `);
    } catch {
      state = 'decision';
      return say("Sorry, I couldn't apply that change. Say approve, edit or cancel.");
    }
  }

  async function intakeTurn(text: string) {
    history.push({ role: 'user', content: text });
    const r = await chatJson<{ say: string; connect?: string | null; task?: { prompt: string; deliver?: 'call' | 'sms' | 'email' } | null }>('fast', [
      { role: 'system', content: `You are ${user && user.assistant_name !== 'kerr' ? `${user.assistant_name}, the kerr AI phone assistant,` : 'kerr, an AI phone assistant'} taking a task from ${user?.name ?? 'the user'}. You already said you are an AI.
${lang === 'en' ? '' : `They speak ${LANGUAGES[lang]!.name}, maybe mixed with English. `}Write "say" in English; it is translated for them.
Goal: understand the task in at most two short questions, then confirm it in one sentence.
Reply JSON {"say": what to speak (1-2 short sentences, no lists or markdown), "connect": null, "task": null until the task is clear, then {"prompt": a complete self-contained task description in English (names, addresses and quoted text as they said them), "deliver": "message", or "call" only if they ask to be called back}}.
If they ask to connect or sign in to an app, set "connect" to its id from: ${APP_IDS.join(', ')} and leave "task" null.
When you set task, "say" must confirm it and tell them you'll message them when it's ready (or call, if they asked for that), so they can hang up. Never promise to send, pay or delete without approval.` },
      ...history,
    ], 400);
    if (r.connect && user && APP_IDS.includes(r.connect)) {
      const sent = await offerConnect(user.id, r.connect).catch(() => null);
      const line = sent ? `I've sent a sign-in link for ${appName(r.connect)} to your ${channelName(user?.id)}. Tap it, sign in once, and I'll take it from there.` : `I couldn't send a sign-in link right now. You can connect ${appName(r.connect)} from your dashboard.`;
      history.push({ role: 'assistant', content: line });
      return say(`${line} Anything else?`);
    }
    history.push({ role: 'assistant', content: r.say });
    if (r.task?.prompt && user) {
      let task;
      try { task = createTask({ userId: user.id, prompt: r.task.prompt, source: 'voice', deliver: r.task.deliver === 'call' ? 'call' : 'sms' }); }
      catch (e) { if (e instanceof ApiError) return end('limit', `${e.message} Goodbye!`); throw e; }
      if (call) updateCall(call.id, { outcome: `task:${task.id}` });
      return end('task_created', r.say);
    }
    say(r.say);
  }

  ws.on('message', async (raw) => {
    let m: any;
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (elsewhere || (!call && m.type !== 'setup')) return;
    try {
      if (m.type === 'setup') {
        if (call) return;
        call = redeemRelayPass(m.customParameters?.pass);
        if (!call) return ws.close(1008, 'invalid pass');
        if (call.purpose === 'business' || call.purpose === 'signup') {
          updateCall(call.id, { status: 'in-progress' });
          elsewhere = true;
          return call.purpose === 'business' ? handleBusinessCall(ws, call) : handleSignupCall(ws, call);
        }
        if (!call.user_id) return ws.close(1008, 'no user');
        user = call.user_id ? getUser(call.user_id) : undefined;
        // English if the voice for their language couldn't start on this call (voice/routes.ts).
        if (user) lang = one('SELECT 1 FROM kv WHERE key = ?', `call-retry:${call.id}`) ? 'en' : callLanguage(user);
        updateCall(call.id, { status: 'in-progress' });
        state = call.purpose === 'intake' ? 'intake' : call.purpose === 'test' ? 'test' : call.purpose === 'report' ? 'report' : 'confirm_time';
        if (call.purpose === 'review' && user) review = waitingApprovals(user.id).map((a) => a.id);
        if (call.purpose === 'approval' && call.approval_id) setStatus(call.approval_id, 'calling');
        const first = review?.[0] ? getApproval(review[0]) : approval();
        if (first) prepareSummary(effectiveAction(first)); // ready by the time they say yes
      } else if (m.type === 'prompt' && m.last !== false) {
        await onPrompt(String(m.voicePrompt ?? ''));
      } else if (m.type === 'dtmf') {
        const d = String(m.digit);
        if (call) appendTranscript(call.id, 'user', `[pressed ${d}]`);
        if (state === 'sms_code') { digits += d; if (digits.length >= 6) await verifyCode(digits.slice(0, 6)); return; }
        if (state === 'test' && d === '1') return route({ intent: 'approve' });
        if (state === 'confirm_time') return route({ intent: d === '3' ? 'not_now' : 'yes' });
        if (state === 'decision') return route({ intent: d === '1' ? 'approve' : d === '2' ? 'edit' : d === '3' ? 'cancel' : 'unclear' });
      } else if (m.type === 'error') {
        console.error('[relay] twilio error', m.description);
      }
    } catch (e) {
      console.error('[relay]', e);
      say("Sorry, something went wrong on my side. Nothing has been approved. I'll message you instead.");
      end('error');
    }
  });

  ws.on('close', () => {
    if (elsewhere) return;
    // If the caller hangs up mid-approval, the approval goes back to pending; it never defaults to approved.
    const a = approval();
    if (a && a.status === 'calling') setStatus(a.id, 'pending');
    // Whatever is still undecided goes to one message, unless it's already in one.
    if (user && (call?.purpose === 'approval' || call?.purpose === 'review')) afterMissedCall(user.id);
  });
}
