/**
 * The orchestrator: the one place that decides how and when to reach the user.
 *
 * Everything that needs the user goes through here, so they aren't phoned for each thing:
 *  - requests are grouped into one WhatsApp message they answer with YES or NO;
 *  - Agent-O-Phone calls only if it's urgent, high risk, asked for, or a message can't be answered, and rarely on its own;
 *  - results are grouped too (outbox.ts), and every line is a plain summary (summary.ts).
 * Which channel to use is decided by the fixed rules in `chooseRoute`; AI only judges how urgent a request is (triage.ts).
 */
import { all, now, one, run } from '../db/index.ts';
import { editByInstruction } from '../approvals/edit.ts';
import { decide, effectiveAction, getApproval, setStatus, type ApprovalRow } from '../approvals/engine.ts';
import { getUser, type User } from '../core/users.ts';
import { enqueue, enqueueOnce, registerJob } from '../jobs/queue.ts';
import { messageUser, nudge } from '../notify/index.ts';
import { pushUser } from '../notify/push.ts';
import { chattingNow, holdMessage, isJustOpening, mustNudge, whatsAppOpen } from '../notify/whatsapp.ts';
import { TO_OTHERS } from '../core/limits.ts';
import { holdFor } from '../core/quiet.ts';
import { ASK_ONE, EXACT } from '../core/language.ts';
import { openOffer } from '../core/chat.ts';
import { placeCall } from '../voice/calls.ts';
import type { Button } from '../voice/twilio.ts';
import { messageText } from '../voice/speech.ts';
import { registerOutboxJobs, tell } from './outbox.ts';
import { parseReply, plainNo, soundsLikeAnswer } from './replies.ts';
import { explain, oneLine, whatChanged } from './summary.ts';

export { heardOnWhatsApp } from '../notify/whatsapp.ts';

const MAX_ITEMS = 8;
const HOUR = 3600_000;
/** Calls Agent-O-Phone makes on its own accord, not counting urgent, high-risk or requested ones. */
const CALLS_PER_DAY = 3;
const CALL_GAP_MS = 2 * HOUR;

/* ── What is waiting ────────────────────────────────────── */

export const waitingApprovals = (userId: string) => all<ApprovalRow>(
  "SELECT * FROM approvals WHERE user_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at", userId, now());

/** Prepared by a job on its own. Regular calls are asked for when the user has just set them up, so those may ring. */
const isGoalItem = (a: ApprovalRow) => effectiveAction(a).type !== 'check_in_calls' && !!one("SELECT 1 FROM goal_links WHERE kind = 'approval' AND ref_id = ?", a.id);
/** The user said it can't wait. */
const userUrgent = (a: ApprovalRow) => !!one('SELECT 1 FROM tasks WHERE id = ? AND urgent = 1', a.task_id);
const isUrgent = (a: ApprovalRow) => Date.parse(a.expires_at) - Date.parse(a.created_at) <= 15 * 60_000 || userUrgent(a);

/** "I'll handle this one myself": it stays in the dashboard, but Agent-O-Phone doesn't ask or call about it again. */
export const hold = (approvalId: string) => run('INSERT OR IGNORE INTO kv (key, value) VALUES (?, ?)', `held:${approvalId}`, now());
const toAsk = (userId: string) => waitingApprovals(userId).filter((a) => !one('SELECT 1 FROM kv WHERE key = ?', `held:${a.id}`));

const wantsCall = (a: ApprovalRow) => !!a.task_id && one<{ deliver: string }>('SELECT deliver FROM tasks WHERE id = ?', a.task_id)?.deliver === 'call';

/* ── Which channel ──────────────────────────────────────── */

export interface RouteInput {
  mode: 'smart' | 'always' | 'never'; canCall: boolean; canAnswerByMessage: boolean;
  urgent: boolean; highRisk: boolean; onlyGoals: boolean; autoCallsLeft: boolean;
  /** They are writing with Agent-O-Phone this minute. */
  chatting?: boolean;
  /** "Call me when it's ready." */
  askedForCall?: boolean;
}
export function chooseRoute(r: RouteInput): 'message' | 'call' {
  if (!r.canCall || r.mode === 'never') return 'message';
  if (r.mode === 'always' || r.askedForCall) return 'call';
  // Nobody wants to be phoned by the one they are chatting with. If they don't answer there, a call follows soon.
  if (r.urgent) return r.chatting && r.canAnswerByMessage && !r.highRisk ? 'message' : 'call';
  if (r.onlyGoals) return 'message'; // background work never rings on its own
  if (r.highRisk) return 'call'; // can only be approved on a call
  if (r.canAnswerByMessage) return 'message';
  return r.autoCallsLeft ? 'call' : 'message';
}

export const callMode = (u: User): RouteInput['mode'] => (u.sms_only ? 'never' : u.always_call ? 'always' : 'smart');
const canCall = (u: User) => !!u.phone && !!u.phone_verified_at && !(u.paused_until && u.paused_until > now());

const autoCallKey = (userId: string) => `auto-calls:${userId}`;
const autoCalls = (userId: string) => (JSON.parse(one<{ value: string }>('SELECT value FROM kv WHERE key = ?', autoCallKey(userId))?.value ?? '[]') as number[]).filter((t) => t > Date.now() - 24 * HOUR);
const autoCallsLeft = (userId: string) => { const c = autoCalls(userId); return c.length < CALLS_PER_DAY && (c.at(-1) ?? 0) < Date.now() - CALL_GAP_MS; };

function onACall(userId: string) {
  return !!one(`SELECT 1 FROM calls WHERE user_id = ? AND created_at > ? AND NOT ${TO_OTHERS} AND status IN ('initiated','queued','ringing','answered','in-progress')`, userId, new Date(Date.now() - 10 * 60_000).toISOString());
}

/* ── Asking by message ──────────────────────────────────── */

const MANY = 'things need your yes:';

interface Ask { id: number; items_json: string; replaced: number; created_at: string }
interface AskItem { id: string; hash: string }
const openAsk = (userId: string) => one<Ask>("SELECT * FROM asks WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1", userId);
const itemsOf = (a: Ask | undefined): AskItem[] => (a ? JSON.parse(a.items_json) : []);
const has = (items: AskItem[], a: ApprovalRow) => items.some((i) => i.id === a.id && i.hash === a.action_hash);
const agentName = (id: string | null) => (id ? one<{ name: string }>('SELECT name FROM agents WHERE id = ?', id)?.name : undefined);

/** Each button names the list it belongs to, so one tapped on an old message can't approve something newer. */
const buttonsOn = (id: number, items: number, byMessage: number): Button[] => (!byMessage ? [{ title: 'CALL ME', id: `call:${id}` }, { title: items === 1 ? 'NO' : 'NO to all', id: `no:${id}` }]
  : items === 1 ? [{ title: 'YES', id: `yes:${id}` }, { title: 'NO', id: `no:${id}` }, { title: 'SHOW', id: `show:${id}` }]
  : [{ title: 'YES to all', id: `yes:${id}` }, { title: 'NO to all', id: `no:${id}` }]);
/** The buttons for an answer that asks again, such as the new version after CHANGE. */
export function buttonsFor(userId: string, text: string): Button[] {
  const ask = openAsk(userId), items = itemsOf(ask);
  if (!ask || !(text.includes(ASK_ONE) || text.includes(MANY)) || !whatsAppOpen(userId)) return [];
  return buttonsOn(ask.id, items.length, items.filter((i) => getApproval(i.id)?.tier !== 'high').length);
}

/** Writes one message listing everything that waits, and remembers exactly which versions it showed. */
async function composeAsk(userId: string, lead?: string): Promise<{ text: string; buttons: Button[] } | null> {
  const waiting = toAsk(userId);
  if (!waiting.length) return null;
  const shown = waiting.slice(0, MAX_ITEMS);
  const canAnswer = whatsAppOpen(userId);
  const lines = await Promise.all(shown.map(async (a) => {
    const who = agentName(a.agent_id);
    return `${who ? `${who}: ` : ''}${await oneLine(effectiveAction(a))}${a.tier === 'high' ? ' (I have to call you for this one)' : ''}`;
  }));
  const one_ = shown.length === 1;
  const byMessage = shown.filter((a) => a.tier !== 'high').length;
  const how = !canAnswer ? 'Decide in your dashboard, or reply CALL ME.'
    : !byMessage ? 'Reply CALL ME when you have a minute, or NO to cancel.'
    : one_ ? 'Reply YES or NO. You can also say SHOW, or CHANGE and what to change.'
    : 'Reply YES or NO for all, or pick: "YES 1, NO 2". SHOW 1 shows the full text.';
  const more = waiting.length > shown.length ? `\n…and ${waiting.length - shown.length} more after these.` : '';
  const list = one_ ? lines[0]! : lines.map((l, i) => `${i + 1}. ${l}`).join('\n');

  // Someone answering the previous list right now must not approve what this one adds.
  const before = itemsOf(openAsk(userId));
  const replaced = before.some((i) => getApproval(i.id)?.status === 'pending') && !shown.every((a) => has(before, a));
  run("UPDATE asks SET status = 'closed' WHERE user_id = ? AND status = 'open'", userId);
  const id = run('INSERT INTO asks (user_id, items_json, replaced) VALUES (?,?,?)', userId, JSON.stringify(shown.map((a): AskItem => ({ id: a.id, hash: a.action_hash }))), replaced ? 1 : 0).lastInsertRowid;
  const buttons = canAnswer ? buttonsOn(Number(id), shown.length, byMessage) : [];
  return { text: `Agent-O-Phone: ${lead ? `${lead}\n\n` : ''}${one_ ? ASK_ONE : `${shown.length} ${MANY}`}\n${list}${more}\n\n${how}`, buttons };
}

/** Reaches out about anything the user hasn't been asked yet. `lead` is news to put on top, e.g. what a goal run found. */
export async function reachOut(userId: string, o: { lead?: string; by?: 'message'; again?: boolean } = {}) {
  const user = getUser(userId);
  if (!user) return;
  const asked = itemsOf(openAsk(userId));
  const fresh = toAsk(userId).filter((a) => o.again || !has(asked, a));
  if (!fresh.length) { if (o.lead) await messageUser(userId, `Agent-O-Phone: ${o.lead}`.slice(0, 1200)); return; }

  // Quiet hours: what can wait does. Only something the user called urgent may ring; short-lived requests are messaged.
  const quiet = holdFor(user);
  if (quiet && !o.again && !fresh.some(isUrgent)) {
    if (o.lead) tell(userId, o.lead);
    enqueueOnce('reach.ask', { userId, by: 'message' }, { delaySeconds: quiet });
    return;
  }
  const by = o.by ?? (quiet && !fresh.some(userUrgent) ? 'message' : undefined);

  const route = by ?? chooseRoute({
    mode: callMode(user), canCall: canCall(user), canAnswerByMessage: whatsAppOpen(userId) || mustNudge(userId),
    urgent: fresh.some(isUrgent), highRisk: fresh.some((a) => a.tier === 'high'), onlyGoals: fresh.every(isGoalItem), autoCallsLeft: autoCallsLeft(userId), chatting: chattingNow(userId), askedForCall: fresh.some(wantsCall),
  });
  if (route === 'call') {
    // They are talking with Agent-O-Phone right now, and this can only be settled on another call: it rings when they hang up.
    if (!o.lead && !fresh.some(isUrgent) && fresh.every((a) => a.tier === 'high' || wantsCall(a)) && onACall(userId)) { enqueueOnce('reach.ask', { userId }, { delaySeconds: 5 }); return; }
    if (o.lead) await messageUser(userId, `Agent-O-Phone: ${o.lead}`.slice(0, 1200)).catch(() => {});
    if (await ring(userId)) return;
  }
  // On top of the message, for devices where they turned it on. Not when they are writing with Agent-O-Phone right now.
  if (!o.again) void (async () => pushUser(userId, { body: fresh.length === 1 ? `Needs your yes: ${await oneLine(effectiveAction(fresh[0]!))}` : `${fresh.length} things need your yes`, url: '/app/approvals', tag: 'ask' }))()
    .catch((e) => console.warn('[push]', (e as Error).message));
  // After a day without a message from the user, WhatsApp only delivers a notice; the list follows when they reply.
  if (mustNudge(userId) && await nudge(userId, 'ask')) {
    if (o.lead) holdMessage(userId, `Agent-O-Phone: ${o.lead}`.slice(0, 1200));
  } else {
    const ask = await composeAsk(userId, o.lead);
    if (!ask) return;
    await messageUser(userId, ask.text.slice(0, 1550), { subject: 'Your yes is needed', buttons: ask.buttons, usual: true });
  }

  // If a one-off request gets no answer, one call later on is worth it. Goals just wait for the next message.
  const direct = fresh.filter((a) => !isGoalItem(a));
  if (o.by !== 'message' && direct.length) {
    const lifetime = Math.min(...direct.map((a) => Date.parse(a.expires_at) - Date.now()));
    const after = direct.some(isUrgent) ? 120_000 : Math.max(120_000, Math.min(lifetime / 2, 3 * HOUR));
    enqueueOnce('reach.escalate', { userId }, { delaySeconds: Math.round(after / 1000) });
  }
}

/**
 * The user wrote for the first time in a day: show them what is waiting. Returns true if their message was only an
 * answer to the notice ("yes", "show me"), which must not count as a yes to something they haven't seen.
 */
export function showAgain(userId: string, text: string): boolean {
  if (!toAsk(userId).length) return false;
  run("UPDATE asks SET status = 'closed' WHERE user_id = ? AND status = 'open'", userId);
  enqueueOnce('reach.ask', { userId, by: 'message', again: true });
  return isJustOpening(text) || !!parseReply(text, MAX_ITEMS);
}

/* ── Calling ────────────────────────────────────────────── */

/** Rings about what is waiting: one item gets its own call, several share one. Returns whether a call was placed. */
export async function ring(userId: string, requested = false): Promise<boolean> {
  const waiting = requested ? waitingApprovals(userId) : toAsk(userId);
  if (!waiting.length || (!requested && onACall(userId))) return false;
  const single = waiting.length === 1 ? waiting[0]! : undefined;
  if (single) setStatus(single.id, 'calling');
  try {
    await placeCall({ userId, purpose: single ? 'approval' : 'review', approvalId: single?.id, taskId: single?.task_id ?? undefined });
  } catch (e) {
    console.error('[orchestrator] call failed:', (e as Error).message);
    if (single) setStatus(single.id, 'pending');
    return false;
  }
  if (!requested) run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', autoCallKey(userId), JSON.stringify([...autoCalls(userId), Date.now()]));
  return true;
}

/** Nobody picked up, or the call ended before everything was decided: the rest goes to a message, not another call. */
export function afterMissedCall(userId: string, approvalId?: string | null) {
  const a = approvalId ? getApproval(approvalId) : undefined;
  if (a?.status === 'calling') setStatus(a.id, 'pending');
  enqueueOnce('reach.ask', { userId, by: 'message' }, { delaySeconds: 3 });
}

/** LATER: pushes back any call Agent-O-Phone was going to make. */
export function postpone(userId: string, hours: number) {
  run("UPDATE jobs SET run_at = ? WHERE kind = 'reach.escalate' AND done_at IS NULL AND json_extract(payload_json, '$.userId') = ?", new Date(Date.now() + hours * HOUR).toISOString(), userId);
}

/* ── Answers by message ─────────────────────────────────── */

const FRESH_LIST_MS = 15_000;

/**
 * Handles YES / NO / SHOW / CHANGE. Only WhatsApp counts as an answer: Twilio signs it and the sender can't be faked,
 * unlike SMS and email. Each yes covers only the exact version that was shown. High risk still needs a call.
 * Returns the reply, or null if the message isn't an answer.
 */
export async function answerByMessage(userId: string, text: string, source: 'whatsapp' | 'voice_note' | 'sms' | 'email', tapped = false): Promise<string | null> {
  const ask = openAsk(userId);
  const items = itemsOf(ask);
  const stillOpen = items.some((i) => { const a = getApproval(i.id); return a && ['pending', 'calling'].includes(a.status); });
  if (!ask || !stillOpen) {
    if (openOffer(userId)) return null; // "yes" to something Agent-O-Phone just offered: a new request, not an approval
    const bare = parseReply(text, 1);
    return bare?.kind === 'decide' && !/\d/.test(text) ? 'Nothing is waiting for your answer right now.' : null;
  }
  const r = parseReply(plainNo(text, items.length), items.length);
  if (!r) return soundsLikeAnswer(text) ? 'To be sure I get it right, please reply just YES or NO.' : null;
  // AI wrote down a voice message, and AI never decides consent. Saying no, or asking to see or change it, is safe.
  if (source === 'voice_note' && r.kind === 'decide' && r.yes.length) return "To approve, please type YES. I can't take a yes from a voice message, in case I misheard.";
  if (source !== 'whatsapp' && source !== 'voice_note') return "I can't take a decision by text or email, because the sender can be faked. Answer on WhatsApp, in your dashboard, or reply CALL ME.";
  if (r.kind === 'unclear') return r.problem;

  // Agent-O-Phone asked something else after the list ("Want a reminder too?"), so this yes may not be meant for it.
  const offer = tapped || r.kind !== 'decide' || !r.yes.length || /\d/.test(text) ? undefined : openOffer(userId);
  if (offer && offer.created_at > ask.created_at) {
    enqueueOnce('reach.ask', { userId, by: 'message', again: true });
    return "I've asked you two things, so I haven't done anything yet. Here is the one that needs your yes; for the other, tell me in a few words.";
  }

  // The list changed moments ago: the user may be answering the one before it.
  if (ask.replaced && Date.now() - Date.parse(ask.created_at) < FRESH_LIST_MS) {
    run('UPDATE asks SET replaced = 0 WHERE id = ?', ask.id);
    return "I'd just sent you a new list, so I haven't done anything yet. Please check it and answer again.";
  }

  if (r.kind === 'show') return show(items[r.item - 1]!);
  if (r.kind === 'change') {
    const a = current(items[r.item - 1]!);
    if (typeof a === 'string') return a;
    const before = effectiveAction(a);
    try { await editByInstruction(a.id, r.text, 'whatsapp'); } catch { return "I couldn't make that change. Try saying it another way, or edit it in your dashboard."; }
    return (await composeAsk(userId, whatChanged(before, effectiveAction(getApproval(a.id)!))))!.text.replace(/^Agent-O-Phone: /, '');
  }

  const done: Record<'approved' | 'cancelled' | 'call' | 'problems', string[]> = { approved: [], cancelled: [], call: [], problems: [] };
  const label = (n: number) => (items.length === 1 ? '' : String(n));
  for (const n of r.no) {
    const a = current(items[n - 1]!, true);
    if (typeof a === 'string') { if (r.no.length + r.yes.length === 1) done.problems.push(a); continue; }
    await decide(a.id, 'cancel', ['whatsapp']);
    done.cancelled.push(label(n));
  }
  for (const n of r.yes) {
    const a = current(items[n - 1]!);
    if (typeof a === 'string') { done.problems.push(items.length === 1 ? a : `${n}: ${a}`); continue; }
    if (a.tier === 'high') { done.call.push(label(n)); continue; }
    await decide(a.id, 'approve', ['whatsapp']);
    done.approved.push(label(n));
  }
  if (items.length === 1) return done.approved.length ? 'On it.' : done.cancelled.length ? "Okay, cancelled. Nothing was done." : done.call.length ? 'I have to call you for this one. Reply CALL ME when you have a minute.' : done.problems[0]!;
  return [
    done.approved.length && `On it: ${done.approved.join(', ')}.`,
    done.cancelled.length && `Cancelled: ${done.cancelled.join(', ')}.`,
    done.call.length && `I have to call you for: ${done.call.join(', ')}. Reply CALL ME when you have a minute.`,
    ...done.problems,
  ].filter(Boolean).join(' ') || 'Those are already decided.';
}

/** A tapped button. It only counts for the list it was sent with; WhatsApp tells us which one was tapped, not AI. */
export async function answerByButton(userId: string, payload: string): Promise<string | null> {
  const [, what, id] = /^(yes|no|show):(\d+)$/.exec(payload) ?? [];
  if (!what) return null;
  if (openAsk(userId)?.id !== Number(id)) {
    if (toAsk(userId).length) enqueueOnce('reach.ask', { userId, by: 'message', again: true });
    return 'That button belongs to an older message, so I haven\'t done anything.';
  }
  return answerByMessage(userId, what.toUpperCase(), 'whatsapp', true);
}

/** The approval as the user was shown it, or why it can't be decided now. */
function current(i: AskItem, cancelling = false): ApprovalRow | string {
  const a = getApproval(i.id);
  if (a?.status === 'calling') return "You're on a call about this, so answer there.";
  if (!a || a.status !== 'pending' || a.expires_at <= now()) return 'This is already decided or has expired.';
  if (!cancelling && a.action_hash !== i.hash) return 'This changed since I showed it to you. Check it in your dashboard first.';
  return a;
}

async function show(i: AskItem) {
  const a = getApproval(i.id)!;
  const action = effectiveAction(a);
  const text = action.type === 'send_email' ? `To: ${[...action.payload.to, ...(action.payload.cc ?? [])].join(', ')}\nSubject: ${action.payload.subject}${action.payload.attachments ? `\nAttached: ${action.payload.attachments.map((f) => f.name).join(', ')}` : ''}\n\n${action.payload.body}`
    : action.type === 'submit_form' ? `${action.payload.title}\n${action.payload.url}\n\n${action.payload.fields.map((f) => `${f.label}: ${f.value}`).join('\n')}` : messageText(action);
  if (!text) return explain(action);
  // Shown word for word, never translated: this is what will be sent.
  return EXACT + (text.length > 1300 ? `${text.slice(0, 1300)}…\n\nThe rest is in your dashboard.` : text);
}

/* ── Jobs ───────────────────────────────────────────────── */

export function registerOrchestratorJobs() {
  registerOutboxJobs();
  registerJob('reach.ask', async ({ userId, by, again }) => reachOut(userId, { by, again }));
  registerJob('reach.call', async ({ userId }) => { if (!(await ring(userId, true))) await reachOut(userId, { by: 'message' }); });
  registerJob('reach.escalate', async ({ userId }) => {
    const user = getUser(userId)!;
    const direct = toAsk(userId).filter((a) => !isGoalItem(a));
    const quiet = holdFor(user);
    if (quiet && !direct.some(userUrgent)) { enqueueOnce('reach.escalate', { userId }, { delaySeconds: quiet }); return; }
    if (direct.length && callMode(user) !== 'never' && canCall(user) && autoCallsLeft(userId)) await ring(userId);
  });
  // Jobs booked before the orchestrator existed.
  for (const old of ['goal.review', 'approval.sms_fallback']) {
    registerJob(old, async (p: { userId?: string; approvalId?: string }) => {
      const userId = p.userId ?? getApproval(p.approvalId ?? '')?.user_id;
      if (userId) enqueue('reach.ask', { userId, by: 'message' });
    });
  }
}
