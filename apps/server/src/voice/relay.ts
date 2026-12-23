import type { WebSocket } from 'ws';
import { Action, withoutName } from '@pah/core';
import { chatJson, type Msg } from '../llm/index.ts';
import { createTask, getTask } from '../agent/tasks.ts';
import { applyEdit, checkSmsCode, decide, effectiveAction, getApproval, sendApprovalCode, setStatus, type ApprovalRow } from '../approvals/engine.ts';
import { getUser, type User } from '../core/users.ts';
import { one } from '../db/index.ts';
import { enqueue } from '../jobs/queue.ts';
import { appendTranscript, getCall, redeemRelayPass, updateCall, type CallRow } from './calls.ts';
import { actionDetails, messageText, prepareSummary, readAloud, spokenSummary } from './speech.ts';
import { channelName } from '../notify/index.ts';
import { offerConnect } from '../integrations/connect.ts';
import { APP_CATALOGUE, appName } from '../integrations/apps.ts';
import { pendingReviews } from '../goals/index.ts';

/**
 * One ConversationRelay WebSocket = one live call. Twilio sends text (STT) and DTMF; we reply with text (TTS).
 * The approval flow is a deterministic state machine; the LLM only classifies what the caller said and rewrites edits.
 * That keeps consent out of the model's hands: only explicit "approve"/1 (+ SMS code for high risk) can approve.
 */
type State = 'intake' | 'confirm_time' | 'preparing' | 'decision' | 'edit_collect' | 'sms_code' | 'report' | 'test' | 'done';

const APP_IDS = APP_CATALOGUE.map((a) => a.toolkit);

type Intent = { intent: 'yes' | 'no' | 'not_now' | 'approve' | 'edit' | 'cancel' | 'details' | 'question' | 'code' | 'unclear'; code?: string; edit_instruction?: string; answer?: string };

const quick: [RegExp, Intent['intent']][] = [
  [/^\s*(approve|approved|i approve|yes,? approve|go ahead and approve)\b/i, 'approve'],
  [/^\s*(cancel|don'?t|do not|stop|no,? cancel|skip|skip it)\b/i, 'cancel'],
  [/^\s*(not now|later|call me later|busy)\b/i, 'not_now'],
  [/^\s*(details|more details|tell me more|(please )?read (it|the|all|everything)|keep (reading|going)|continue|go on)\b/i, 'details'],
  [/^\s*(yes|yeah|yep|sure|okay|ok|go ahead)\W*$/i, 'yes'],
];

export function handleRelaySocket(ws: WebSocket) {
  let call: CallRow | undefined;
  let user: User | undefined;
  let state: State = 'done';
  let unclear = 0;
  let digits = '';
  let readFrom = 0; // how far "read it" has got through the current message
  const history: Msg[] = [];

  const say = (text: string, last = true) => {
    if (ws.readyState !== ws.OPEN) return;
    ws.send(JSON.stringify({ type: 'text', token: text, last }));
    if (call) appendTranscript(call.id, 'assistant', text);
  };
  const end = (outcome: string, after?: string) => {
    if (after) say(after);
    state = 'done';
    if (call) updateCall(call.id, { outcome });
    // give TTS time to finish before ending the session
    setTimeout(() => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ type: 'end', handoffData: JSON.stringify({ outcome }) })), after ? 4500 : 200);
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
    const text = await spokenSummary(a, effectiveAction(a), agentName(a.agent_id));
    state = 'decision';
    say(before + text);
  }

  /** "Read it" reads the whole message in parts; other actions list their key fields. */
  function details(a: ApprovalRow) {
    const action = effectiveAction(a);
    const text = messageText(action);
    if (!text) return say(`${actionDetails(action)} Say approve, edit or cancel.`);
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
Return JSON {"intent": one of yes|no|not_now|approve|edit|cancel|details|question|code|unclear, "code": six digits if they read a code, "edit_instruction": the requested change if intent is edit, "answer": a one-sentence spoken answer if intent is question, using only the structured action}.
"details" when they want more information, or the message read out or continued.
"approve" only when they clearly approve. If they ask to change something, intent is edit. Never invent consent.` },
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
        if (i.intent === 'yes' || i.intent === 'details') return end('report_delivered', `${result.spoken ?? 'The task is done.'} I've also emailed you the details. Goodbye!`);
        return end('rescheduled', `No problem, I'll send the update to your ${channelName()} instead. Goodbye!`);
      }
      case 'confirm_time':
        if (review && (i.intent === 'not_now' || i.intent === 'no' || i.intent === 'cancel')) {
          enqueue('goal.review', { userId: user!.id }, { delaySeconds: 3 * 3600 });
          return end('not_now', "No problem, I'll call again in a few hours. Nothing is sent until you say yes. Goodbye!");
        }
        if (review) return presentNext();
        if (i.intent === 'not_now' || i.intent === 'no' || i.intent === 'cancel') {
          if (a) { setStatus(a.id, 'pending'); enqueue('approval.call', { approvalId: a.id, attempt: (call?.attempt ?? 1) + 1 }, { delaySeconds: 15 * 60 }); }
          return end('not_now', "No problem, I'll call back in about fifteen minutes. Nothing will happen until you approve. Goodbye!");
        }
        return present(a!);
      case 'decision':
        if (i.intent === 'approve') return approve();
        if (i.intent === 'cancel') { await decide(a!.id, 'cancel', ['voice']); return finishItem('cancelled', "Okay, I've cancelled it. Nothing was sent. Goodbye!"); }
        if (i.intent === 'details') return details(a!);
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
    if (unclear >= 3 && review) return end('unclear', "Sorry, I'm having trouble hearing you. You can review these in the dashboard. Nothing is sent until you approve. Goodbye!");
    if (unclear >= 3) {
      enqueue('approval.sms_fallback', { approvalId: call!.approval_id });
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
      return say(`Thanks. I've sent a six-digit code to your ${channelName()}. Please read it to me.`);
    }
    await decide(a.id, 'approve', ['voice']);
    return finishItem('approved', `Approved. I'll take care of it now and send a recap to your ${channelName()}. Goodbye!`);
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
    const current = effectiveAction(a);
    say('One moment while I update that.', true);
    try {
      const next = await chatJson<Action>('smart', [
        { role: 'system', content: 'You edit a structured action JSON according to the user\'s spoken instruction. Return the full updated action JSON with the same "type" and only the requested change. Keep the same keys. Do not add recipients unless asked.' },
        { role: 'user', content: `Action: ${JSON.stringify(current)}\nInstruction: ${instruction}` },
      ], 1500);
      const updated = await applyEdit(a.id, Action.parse(next));
      return await present(updated, 'Updated. ');
    } catch {
      state = 'decision';
      return say("Sorry, I couldn't apply that change. Say approve, edit or cancel.");
    }
  }

  async function intakeTurn(text: string) {
    history.push({ role: 'user', content: text });
    const r = await chatJson<{ say: string; connect?: string | null; task?: { prompt: string; deliver?: 'call' | 'sms' | 'email' } | null }>('fast', [
      { role: 'system', content: `You are ${user && user.assistant_name !== 'kerr' ? `${user.assistant_name}, the kerr AI phone assistant,` : 'kerr, an AI phone assistant'} taking a task from ${user?.name ?? 'the user'}. You already said you are an AI.
Goal: understand the task in at most two short questions, then confirm it in one sentence.
Reply JSON {"say": what to speak (1-2 short sentences, no lists or markdown), "connect": null, "task": null until the task is clear, then {"prompt": a complete self-contained task description, "deliver": "call"}}.
If they ask to connect or sign in to an app, set "connect" to its id from: ${APP_IDS.join(', ')} and leave "task" null.
When you set task, "say" must confirm it and tell them you'll call back so they can hang up. Never promise to send, pay or delete without approval.` },
      ...history,
    ], 400);
    if (r.connect && user && APP_IDS.includes(r.connect)) {
      const sent = await offerConnect(user.id, r.connect).catch(() => null);
      const line = sent ? `I've sent a sign-in link for ${appName(r.connect)} to your ${channelName()}. Tap it, sign in once, and I'll take it from there.` : `I couldn't send a sign-in link right now. You can connect ${appName(r.connect)} from your dashboard.`;
      history.push({ role: 'assistant', content: line });
      return say(`${line} Anything else?`);
    }
    history.push({ role: 'assistant', content: r.say });
    if (r.task?.prompt && user) {
      const task = createTask({ userId: user.id, prompt: r.task.prompt, source: 'voice', deliver: r.task.deliver ?? 'call' });
      if (call) updateCall(call.id, { outcome: `task:${task.id}` });
      return end('task_created', r.say);
    }
    say(r.say);
  }

  ws.on('message', async (raw) => {
    let m: any;
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (!call && m.type !== 'setup') return;
    try {
      if (m.type === 'setup') {
        if (call) return;
        call = redeemRelayPass(m.customParameters?.pass);
        if (!call) return ws.close(1008, 'invalid pass');
        user = call.user_id ? getUser(call.user_id) : undefined;
        updateCall(call.id, { status: 'in-progress' });
        state = call.purpose === 'intake' ? 'intake' : call.purpose === 'test' ? 'test' : call.purpose === 'report' ? 'report' : 'confirm_time';
        if (call.purpose === 'review' && user) review = pendingReviews(user.id);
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
    // If the caller hangs up mid-approval, the approval goes back to pending; it never defaults to approved.
    const a = approval();
    if (a && a.status === 'calling') setStatus(a.id, 'pending');
  });
}
