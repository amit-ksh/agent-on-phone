import { cancelApproval, effectiveAction } from '../approvals/engine.ts';
import { all, run } from '../db/index.ts';
import { goalCommand, setGoalStatus, type GoalRow } from '../goals/index.ts';
import { enqueueOnce } from '../jobs/queue.ts';
import { chatJson } from '../llm/index.ts';
import { describeAction } from '../voice/speech.ts';
import { hold, waitingApprovals } from './index.ts';

/**
 * The first look at anything a person asks, from any channel. It separates instructions about kerr itself
 * ("stop the job search", "don't call me about this") from work to do, and says how to handle the work.
 *
 * AI reads the request, but it can only ever do harmless things here: stop, pause, hold, cancel, or call less.
 * There is no way to approve: if someone writes "send them all", they are asked for a plain YES.
 */
export interface Control { do: 'stop_goal' | 'pause_goal' | 'resume_goal' | 'hold' | 'cancel' | 'never_call' | 'call_when_it_matters' | 'ask_again' | 'status'; n?: number }
export interface Triage { controls: Control[]; task: string | null; goal: boolean; urgent: boolean; callMe: boolean; language?: string }

const activeGoals = (userId: string) => all<GoalRow>("SELECT * FROM goals WHERE user_id = ? AND status != 'stopped' ORDER BY created_at DESC LIMIT 10", userId);
const WITH_NUMBER = ['stop_goal', 'pause_goal', 'resume_goal', 'hold', 'cancel'];
const DOES = [...WITH_NUMBER, 'never_call', 'call_when_it_matters', 'ask_again', 'status'];

export async function triage(userId: string, request: string): Promise<Triage> {
  // What's attached is material for the task, not instructions about kerr.
  const [text = '', ...attached] = request.split('\n\n[Attached ');
  const goals = activeGoals(userId);
  const waiting = waitingApprovals(userId).slice(0, 10);
  // The stronger model: a small one stopped the job search for "add a task to stop the milk delivery".
  const r = await chatJson<Record<string, any>>('smart', [
    { role: 'system', content: `You route requests for kerr, a personal assistant. Split what the user wrote into instructions about kerr itself and work to do.
kerr's ongoing goals: ${goals.length ? goals.map((g, i) => `${i + 1}. ${g.title} (${g.status})`).join('; ') : 'none'}
Requests waiting for the user's yes: ${waiting.length ? waiting.map((a, i) => `${i + 1}. ${describeAction(effectiveAction(a))}`).join('; ') : 'none'}
Reply JSON {"controls": [...], "task": string|null, "ongoing": bool, "urgent": bool, "call_me": bool, "language": code}.
The user may write in any language, or a mix. "language": the one they wrote in, like "en", "hi", "ta", "es"; use "hi-Latn" for Hindi in English letters. Names, links and text to send don't count.
"controls": instructions about kerr, each {"do": ..., "n": number from the lists above}:
 stop_goal / pause_goal / resume_goal (n = goal): "stop looking for jobs" stops that goal, it is not a to-do app task;
 hold (n = waiting request): the user will review or handle it themselves, or doesn't want to be called about it;
 cancel (n = waiting request): only if they clearly say not to do it;
 never_call: only if they never want calls about anything; call_when_it_matters: they want calls again;
 ask_again: they want the waiting requests to go ahead (kerr then shows them and asks for a plain YES);
 status: they ask what kerr is doing or what is waiting.
 One entry per goal or request. Most requests have none: use []. Use a control only when the user talks about kerr, its goals or the waiting requests above, never for work in another app or about another person. Never use a number that isn't listed.
Examples (with a goal 1 "Find a job" and waiting requests 1 and 2):
 "add a task to stop the milk delivery" → controls [], task the whole text
 "email Sam that the job is done" → controls [], task the whole text
 "send the waiting emails" → controls [{"do":"ask_again"}], task null
 "what are you working on?" → controls [{"do":"status"}], task null
 "stop the job search and find me a flat" → controls [{"do":"stop_goal","n":1}], task "find me a flat"
"task": the work that is left, in the user's words and complete on its own (e.g. "Send me the link of the job sheet"), or null if nothing is left.
"ongoing": true if the task should keep running over days or weeks until stopped (e.g. "help me get a new job", "chase my invoices every Monday"); false for a one-off (e.g. "email Priya").
"urgent": true only if it must happen within about an hour ("right now", "before my 3 pm flight"). Most requests are not urgent.
"call_me": true only if the user asks to be phoned themselves: "call me when it's done" is true. "Call the dentist" and "book a call" are false.` },
    { role: 'user', content: text.slice(0, 4000) },
  ], 700);
  const controls = (Array.isArray(r.controls) ? r.controls : []).filter((c): c is Control => {
    if (!c || !DOES.includes(c.do)) return false;
    if (!WITH_NUMBER.includes(c.do)) return true;
    return Number.isInteger(c.n) && c.n >= 1 && c.n <= (c.do.endsWith('_goal') ? goals : waiting).length;
  });
  // Without a control, the whole request is the task: the model's rewording is only used to take controls out.
  const left = typeof r.task === 'string' && r.task.trim() ? r.task.trim() : null;
  const task = controls.length ? left && [left, ...attached].join('\n\n[Attached ') : request;
  return {
    controls, task, goal: r.ongoing === true, urgent: r.urgent === true,
    language: typeof r.language === 'string' ? r.language : undefined,
    // In English the words must really be there:
    callMe: r.call_me === true && (/\b(call|phone|ring)\s+me\b/i.test(text) || !/^en/i.test(String(r.language ?? 'en'))), // small models mix up who should be called
  };
}

/** Carries out instructions about kerr and says in plain words what was done. */
export function applyControls(userId: string, controls: Control[], source: string): string {
  const goals = activeGoals(userId);
  const waiting = waitingApprovals(userId).slice(0, 10);
  const said: string[] = [];
  const held: number[] = [], cancelled: string[] = [];
  for (const c of controls) {
    const g = goals[(c.n ?? 0) - 1], a = waiting[(c.n ?? 0) - 1];
    if (c.do === 'stop_goal' && g) { setGoalStatus(g.id, 'stopped'); said.push(`Stopped "${g.title}".`); }
    if (c.do === 'pause_goal' && g) { setGoalStatus(g.id, 'paused'); said.push(`Paused "${g.title}". Say RESUME to continue.`); }
    if (c.do === 'resume_goal' && g) { setGoalStatus(g.id, 'running'); said.push(`Resumed "${g.title}".`); }
    if (c.do === 'hold' && a) { hold(a.id); held.push(c.n!); }
    if (c.do === 'cancel' && a) { cancelApproval(a.id, [source]); cancelled.push(describeAction(effectiveAction(a))); }
    if (c.do === 'never_call') { run('UPDATE users SET sms_only = 1, always_call = 0 WHERE id = ?', userId); said.push("I won't call you any more, only message."); }
    if (c.do === 'call_when_it_matters') { run('UPDATE users SET sms_only = 0, always_call = 0 WHERE id = ?', userId); said.push("I'll call only when it matters."); }
    if (c.do === 'ask_again') { enqueueOnce('reach.ask', { userId, by: 'message', again: true }); said.push(waiting.length ? "I'll show you what's waiting. I need a plain YES from you to go ahead." : 'Nothing is waiting for your yes.'); }
    if (c.do === 'status') said.push(goalCommand(userId, 'status')!, waiting.length ? `${waiting.length === 1 ? 'One thing needs' : `${waiting.length} things need`} your yes.` : '');
  }
  if (cancelled.length) said.push(cancelled.length === 1 ? `Cancelled: I won't ${cancelled[0]}.` : `Cancelled ${cancelled.length} requests.`);
  if (held.length) said.push(`I won't call or ask about ${held.length === 1 ? 'that' : `those ${held.length}`} again. ${held.length === 1 ? "It's" : "They're"} in your dashboard whenever you want to look.`);
  return said.filter(Boolean).join(' ');
}
