/**
 * Jobs that Agent-O-Phone does on its own: later, again and again, before a date, or when something happens ("remind me at 9",
 * "every Monday chase my invoices", "help me get a new job"). In the code they are called goals.
 *
 * AI plans each one: what to ask, which apps, when to run and what each run does. The dates themselves are worked out
 * by core/clock.ts. Every run is an ordinary task, so risk levels, approvals, receipts and run-once all apply, and a
 * job's approvals are asked for together, after the run. A plain reminder needs no AI when it goes off.
 */
import { z } from 'zod';
import { all, newId, now, one, run } from '../db/index.ts';
import { createTask, logDone, taskEvent } from '../agent/tasks.ts';
import { comingDays, localTime, nextTime, onSaidDay, sayTime, sayWhen, When, zoneOf } from '../core/clock.ts';
import { CheckInPlan } from '../core/checkin.ts';
import { langOf } from '../core/language.ts';
import { getUser, type User } from '../core/users.ts';
import { dueSoon, line, Note, remember } from '../memory/index.ts';
import { callMode, hold, reachOut } from '../orchestrator/index.ts';
import type { Recipe } from '../recipes/index.ts';
import { placeCall } from '../voice/calls.ts';
import { askForCheckIn, changeCheckIn, CHECK_IN_RULES, dropAsk, planCheckIn, registerCheckInJobs, runCheckIn } from './checkins.ts';
import { REGULAR, REGULAR_CALL } from '../orchestrator/triage.ts';
import { mailSince, watchMail } from './mail.ts';
import { checkReply } from './replies.ts';
import { enqueue, registerJob } from '../jobs/queue.ts';
import { chatJson } from '../llm/index.ts';
import { messageUser } from '../notify/index.ts';
import { APP_CATALOGUE, appName } from '../integrations/apps.ts';
import { chooseApp } from '../integrations/choose.ts';
import { offerConnect } from '../integrations/connect.ts';
import { activeConnections } from '../integrations/tools.ts';
import { askOnCall } from '../voice/live.ts';
import { registerWatchJobs, syncWatches, takeChanges } from './watches.ts';
import type { InboundFile } from '../agent/files.ts';

export const GoalPlan = z.object({
  title: z.string().min(3).max(80),
  /** When it runs. Jobs from before exact times only have a cadence. */
  when: When.optional(),
  cadence: z.enum(['hourly', 'daily', 'weekly']).default('daily'),
  /** Just say this when the time comes: a reminder, with no work to do. */
  say: z.string().min(2).max(400).optional(),
  /** They asked to be phoned, not messaged. */
  by_call: z.boolean().default(false),
  /** 'always': a summary they want every time. 'news': stay quiet unless something came up. */
  report: z.enum(['always', 'news']).default('news'),
  recipe: z.string().max(60).optional(),
  /** One look whether an email was answered (replies.ts). Set by code only, never by AI. */
  reply: z.object({ to: z.string(), subject: z.string(), sent: z.string() }).optional(),
  /** Regular calls to someone they care about (checkins.ts). Built and checked by code, one yes for all of them. */
  check_in: CheckInPlan.optional(),
  /** Dates they told us along with the request ("mom's birthday is 14 March, remind me"); saved when the job is made. */
  save: z.array(Note).max(10).optional(),
  needs: z.array(z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/), question: z.string().max(200), file: z.boolean().default(false) })).max(6).default([]),
  apps: z.array(z.string()).max(5).default([]),
  each_run: z.string().min(1).max(1500),
  max_actions_per_run: z.number().int().min(1).max(10).default(5),
  stop_when: z.string().max(200).optional(),
  watch: z.array(z.object({
    url: z.string().regex(/^https?:\/\//).max(500).optional(),
    search: z.string().min(3).max(200).optional(),
    look_for: z.string().min(3).max(300),
  }).refine((w) => !!w.url !== !!w.search, 'give a url or a search')).max(2).default([]),
});
export type GoalPlan = z.infer<typeof GoalPlan>;

export type GoalStatus = 'setting_up' | 'running' | 'paused' | 'stopped' | 'done';
export interface GoalRow {
  id: string; user_id: string; title: string; request: string; plan_json: string; answers_json: string; memory_json: string;
  status: GoalStatus; last_asked: string | null; next_run_at: string | null; last_run_at: string | null; runs: number; created_at: string; updated_at: string;
}

const APP_IDS = APP_CATALOGUE.map((a) => a.toolkit);
const CADENCE_S: Record<GoalPlan['cadence'], number> = { hourly: 3600, daily: 86_400, weekly: 7 * 86_400 };

export const getGoal = (id: string) => one<GoalRow>('SELECT * FROM goals WHERE id = ?', id);
export const planOf = (g: GoalRow) => GoalPlan.parse(JSON.parse(g.plan_json));
export const answersOf = (g: GoalRow) => JSON.parse(g.answers_json) as Record<string, string>;
export const memoryOf = (g: GoalRow) => JSON.parse(g.memory_json) as string[];
export const setGoal = (id: string, fields: Partial<Pick<GoalRow, 'status' | 'title' | 'plan_json' | 'answers_json' | 'memory_json' | 'last_asked' | 'next_run_at' | 'last_run_at'>>) => {
  const keys = Object.keys(fields);
  run(`UPDATE goals SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...Object.values(fields), now(), id);
};

/* ── Planning ───────────────────────────────────────────── */

const PLAN_RULES = `"title": short title,
"when": when it runs, one of:
  {"type":"once","at":"YYYY-MM-DDTHH:MM"} one time, or {"type":"once","in_minutes":N} for "in 20 minutes", "in 2 hours";
  {"type":"every","unit":"hour"|"day"|"week"|"month"|"year","at":["HH:MM"],"days":["mon"..."sun"] (for week, or weekdays only),"day":1-31 (for month and year),"month":1-12 (for year),"until":"YYYY-MM-DD" only if they gave an end};
  {"type":"before","days":N,"kinds":[from bill, subscription, person, date, document, purchase, parcel],"at":["HH:MM"]} N days before dates Agent-O-Phone has saved ("3 days before my bills", "on birthdays" = 0). Add "names":[...] if it's only about certain ones. Only for being told ahead of a date;
  {"type":"email","from":sender,"about":words} when such an email arrives.
  24-hour times on the user's clock. If they gave no time, use a sensible one ("morning" 08:00, "evening" 18:00, "night" 21:00, otherwise 09:00).
"say": only for a plain reminder: the words to send when the time comes, e.g. "Time to take your medicine". With "before", the thing and its date are filled in for you, so for just being told use "say":"Coming up". Leave it out if there is work to do at that time.
"save": dates, bills, birthdays or parcels the user told you in this request, so Agent-O-Phone can work with them: [{"kind":"person"|"bill"|"subscription"|"date"|"document"|"parcel"|"purchase","name":"Mom","date":"YYYY-MM-DD" the next time it comes,"repeats":"week"|"month"|"quarter"|"year","amount":number}]; [] if none,
"by_call": true only if they ask to be called or woken by phone,
"report": "always" if they want a message every time (a summary, a daily brief), "news" if only when something comes up,
"needs": [{"key": snake_case, "question": one short question for the user, "file": true if the answer is a document like a resume}] (only what you truly need and can't find yourself, at most 6; [] for reminders and summaries),
"apps": app ids it must use, only from: ${APP_IDS.join(', ')} (e.g. gmail to email people as the user; [] if it can work without. As few as possible: Agent-O-Phone keeps lists, notes, dates and reminders itself, so never an app for those unless the user named it),
"each_run": precise instructions for one run (what to look up, how to choose, what to draft, what to track),
"max_actions_per_run": how many actions needing approval one run may prepare (1-10),
"stop_when": when the job is complete, if that's clear,
"watch": [{"url": a page the user named, or "search": a web search, "look_for": which change matters}] (at most 2; a change starts a run early. Only when reacting quickly helps, e.g. a price or a sold-out page; otherwise []. Never guess a url)`;

/** The clock a job runs on: the user's, or that of the person it phones. */
const zoneOfPlan = (g: GoalRow, plan: GoalPlan) => plan.check_in?.zone ?? zoneOf(getUser(g.user_id)!);

const clockFor = (u: User) => { const zone = zoneOf(u), t = localTime(zone); return `It is now ${t.weekday} ${t.day} ${t.time} for the user (${zone}). The next days: ${comingDays(zone)}.`; };

/** Keeps the things to save that make sense; empty values are left out. */
function readNotes(v: unknown): Note[] | undefined {
  const notes = (Array.isArray(v) ? v : []).flatMap((n) => { const p = Note.safeParse(n && typeof n === 'object' ? Object.fromEntries(Object.entries(n).filter(([, x]) => x !== '' && x !== null)) : n); return p.success ? [p.data] : []; });
  return notes.length ? notes.slice(0, 10) : undefined;
}

/** "In 20 minutes" becomes a time on the user's clock: the nearest full minute that is still to come. */
function readWhen(v: unknown, zone: string): unknown {
  const w = v as { type?: string; in_minutes?: unknown } | null | undefined;
  if (w?.type !== 'once' || w.in_minutes === undefined) return v || undefined;
  const n = Number(w.in_minutes);
  if (!(n > 0 && n <= 60 * 24 * 366)) return undefined;
  const t = localTime(zone, new Date(Math.max(Math.round(Date.now() / 60_000 + n), Math.floor(Date.now() / 60_000) + 1) * 60_000));
  return { type: 'once', at: `${t.day}T${t.time}` };
}

/** Checks a plan written by AI. A malformed watch or recipe is dropped; a time that can't happen refuses the plan. */
function readPlan(r: Partial<GoalPlan>, user: User): GoalPlan | null {
  const watch = (Array.isArray(r.watch) ? r.watch : []).filter((w) => GoalPlan.shape.watch.safeParse([w]).success).slice(0, 2);
  const drop = <T>(v: T | null | undefined | '') => v || undefined;
  const plan = GoalPlan.safeParse({
    ...r, reply: undefined, check_in: undefined, watch, stop_when: drop(r.stop_when), say: drop(r.say), when: readWhen(r.when, zoneOf(user)), by_call: r.by_call === true, report: r.report === 'always' ? 'always' : 'news',
    needs: r.say ? [] : r.needs ?? undefined, each_run: r.each_run || r.say || undefined, save: readNotes(r.save), max_actions_per_run: r.max_actions_per_run || undefined, apps: r.say ? [] : (r.apps ?? []).filter((a) => APP_IDS.includes(a)),
  });
  if (!plan.success) return null;
  const { when } = plan.data;
  if (when && when.type !== 'email' && !nextTime(when, zoneOf(user))) return null;
  if (when?.type === 'email' && !plan.data.apps.includes('gmail')) plan.data.apps.push('gmail');
  return plan.data;
}

/** Plans a job that runs later or keeps running. Returns null if the request can't be one, so it stays an ordinary task. */
export async function planGoal(request: string, user: User, recipe?: Recipe, reminder = false): Promise<GoalPlan | null> {
  const sure = reminder || REGULAR.test(request) || REGULAR_CALL.test(request); // then there is no way out: small models take any they are offered
  const r = await chatJson<{ is_goal: boolean } & Partial<GoalPlan>>('smart', [
    { role: 'system', content: `You plan work for Agent-O-Phone, an assistant that acts for a user and asks them before anything risky.
The request is for later, repeats, or goes on until the user says stop. ${reminder ? 'They asked to be reminded, even if it is only a minute from now.' : sure ? 'It repeats, so it is a goal.' : 'Set is_goal to false only if it clearly should be done right now, once.'}
${clockFor(user)}
${sure ? 'Return' : 'If it is for later or ongoing, return'} JSON: {"is_goal": true, ${PLAN_RULES},
${CHECK_IN_RULES}}.
Runs can search and read the web, look up live jobs, flights, hotels, places, shop prices and stock prices, and use what Agent-O-Phone has saved about the user (shopping list, bills, subscriptions, birthdays, documents, parcels).
${reminder ? 'They do the thing themselves; you only plan when to remind them.' : `${sure ? '' : 'Otherwise return {"is_goal": false}. '}Never plan anything that needs passwords, payments, or logging in to websites on the user's behalf.`}${recipe ? `\nHow this kind of job is usually done: ${recipe.steps}` : ''}` },
    { role: 'user', content: request },
  ], 1200);
  if (!r.is_goal && !sure) return null;
  const calls = planCheckIn(r, user, request);
  if (calls) return calls;
  const plan = readPlan(r, user);
  if (plan?.when) plan.when = onSaidDay(plan.when, request, zoneOf(user));
  return plan && { ...plan, recipe: plan.say ? undefined : recipe?.id };
}

/** `say`: how to tell the user what comes next, when not by message. */
export async function createGoal(userId: string, request: string, plan: GoalPlan, say?: Say) {
  const id = newId('goal');
  if (plan.save?.length) {
    remember(userId, plan.save);
    if (plan.when?.type === 'before') plan = { ...plan, when: { ...plan.when, names: plan.save.map((n) => n.name) } };
  }
  run('INSERT INTO goals (id, user_id, title, request, plan_json) VALUES (?,?,?,?,?)', id, userId, plan.title, request.slice(0, 4000), JSON.stringify(plan));
  await advanceSetup(id, say);
  return getGoal(id)!;
}

/** Books one look for an answer to an email. Nothing to ask, and the user hears about it with "Email sent". */
export function bookReplyCheck(userId: string, day: string, reply: NonNullable<GoalPlan['reply']>) {
  const id = newId('goal'), title = `An answer from ${reply.to}`.slice(0, 80);
  const plan: GoalPlan = GoalPlan.parse({ title, when: { type: 'once', at: `${day}T10:00` }, each_run: `Look whether ${reply.to} answered "${reply.subject}", and tell the user if not.`, reply });
  run('INSERT INTO goals (id, user_id, title, request, plan_json) VALUES (?,?,?,?,?)', id, userId, title, `Tell me if ${reply.to} doesn't answer "${reply.subject}"`, JSON.stringify(plan));
  start(getGoal(id)!);
}

/* ── Setup: ask for what's missing, then start ──────────── */

type Say = (text: string) => unknown;
/** What a job still has to know before it can start. */
export function setupQuestions(goalId: string): string[] {
  const g = getGoal(goalId);
  if (!g) return [];
  const answers = answersOf(g);
  return planOf(g).needs.filter((n) => !answers[n.key]).map((n) => n.question);
}
/** It was asked on a call that ended before they answered. */
export async function askInWriting(goalId: string) { setGoal(goalId, { last_asked: null }); await advanceSetup(goalId); }

/** Asks for whatever the goal still needs (answers, app sign-ins); starts it once nothing is missing. */
export async function advanceSetup(goalId: string, say?: Say) {
  const g = getGoal(goalId);
  if (!g || g.status !== 'setting_up') return;
  const plan = planOf(g);
  const answers = answersOf(g);
  const missingNeeds = plan.needs.filter((n) => !answers[n.key]);
  const connected = (await activeConnections(g.user_id).catch(() => [])).map((c) => c.toolkit);
  // A job that waits for an email needs the inbox it can watch; for the rest any app that does the job will do.
  const choices = plan.apps.map((a) => chooseApp(getUser(g.user_id)!, a, { connected, said: g.request, exact: a === 'gmail' && plan.when?.type === 'email' }));
  const missingApps = choices.flatMap((c) => (c.ask ? [c.ask] : []));

  if (plan.check_in && !missingNeeds.length) {
    const text = plan.check_in.asked ? undefined : await askForCheckIn(goalId);
    if (text) await (say ? say(text) : messageUser(g.user_id, `Agent-O-Phone: ${text}`, { subject: g.title }).catch(() => {}));
    return;
  }
  if (!missingNeeds.length && !missingApps.length) {
    const user = getUser(g.user_id)!;
    setGoal(goalId, { plan_json: JSON.stringify({ ...plan, apps: [...new Set(choices.flatMap((c) => c.use ?? []))] }) });
    start(g);
    if (plan.watch.length) syncWatches(goalId);
    const when = plan.when ? sayWhen(plan.when, zoneOf(user)) : plan.cadence === 'hourly' ? 'every hour' : plan.cadence === 'weekly' ? 'every week' : 'every day';
    const nothingYet = plan.when?.type === 'before' && !dueSoon(g.user_id, 400, plan.when.kinds, plan.when.names).length;
    const text = nothingYet ? `okay, I'll tell you ${when}. I don't know any such dates yet, so tell me them, like "rent of 9000 is due on the 1st every month".`
      : plan.when?.type === 'before' && plan.say ? `okay, I'll tell you ${when}.`
      : plan.say ? `okay, I'll ${plan.by_call && callMode(user) !== 'never' ? 'call' : 'remind'} you ${when}: ${langOf(user.language) === 'en' ? `"${plan.say}"` : plan.say}`
      : plan.when?.type === 'once' ? `okay, I'll do this ${when}: ${g.title}.`
      : `all set for "${g.title}". I'll work on it ${when} and message you when ${plan.report === 'always' ? "it's ready" : 'something needs your yes'}. Reply STOP to end it or PAUSE to pause.`;
    await messageUser(g.user_id, `Agent-O-Phone: ${text}`, { subject: `Started: ${g.title}` }).catch(() => {});
    return;
  }
  // Ask once for the current set of missing items; never repeat the same question set.
  const asking = JSON.stringify({ needs: missingNeeds.map((n) => n.key), apps: missingApps });
  if (g.last_asked === asking) return;
  setGoal(goalId, { last_asked: asking });
  // While they are on the phone with Agent-O-Phone, it asks there, one thing at a time.
  if (missingNeeds.length && !missingNeeds[0]!.file && askOnCall(g.user_id, goalId, missingNeeds[0]!.question, 'goal')) return;
  const lines = missingNeeds.map((n, i) => `${i + 1}. ${n.question}${n.file ? ' (send the file here: PDF, Word, or a photo)' : ''}`);
  if (lines.length) {
    await messageUser(g.user_id, `Agent-O-Phone: to start "${g.title}" I need:\n${lines.join('\n')}\nReply here; one message with everything is fine.`, { subject: `A few questions for "${g.title}"` }).catch(() => {});
  }
  for (const ask of new Map(missingApps.map((a) => [a.join(), a])).values()) await offerConnect(g.user_id, ask).catch(() => null);
}

/** Re-checks goals that are waiting for apps, e.g. right after the user connects one. */
export async function advanceSetupForUser(userId: string) {
  for (const g of all<{ id: string }>("SELECT id FROM goals WHERE user_id = ? AND status = 'setting_up'", userId)) await advanceSetup(g.id);
}

/** The job that is waiting for an answer from the user, if any. One that only waits for an app isn't: messages go on as usual. */
export const goalAsking = (userId: string) => all<GoalRow>("SELECT * FROM goals WHERE user_id = ? AND status = 'setting_up' AND last_asked IS NOT NULL ORDER BY created_at DESC", userId).find((g) => planOf(g).needs.some((n) => !answersOf(g)[n.key]));

/** A reply to setup questions: maps it (and any files) onto the goal's needs, then continues setup. */
export async function answerSetup(goalId: string, text: string, files: InboundFile[] = []) {
  const g = getGoal(goalId)!;
  const plan = planOf(g);
  const answers = answersOf(g);
  const open = plan.needs.filter((n) => !answers[n.key]);
  // Files go to the first unanswered file question.
  for (const f of files) {
    const need = open.find((n) => n.file && !answers[n.key]);
    if (need) answers[need.key] = `[${f.name}]\n${f.text}`.slice(0, 20_000);
  }
  const textNeeds = open.filter((n) => !answers[n.key]);
  if (text.trim() && textNeeds.length) {
    const r = await chatJson<Record<string, string | null>>('fast', [
      { role: 'system', content: `Map the user's reply onto these questions. Return JSON with exactly these keys and the answer text, or null if the reply doesn't answer it: ${JSON.stringify(Object.fromEntries(textNeeds.map((n) => [n.key, n.question])))}` },
      { role: 'user', content: text.slice(0, 4000) },
    ], 600);
    for (const n of textNeeds) if (typeof r[n.key] === 'string' && r[n.key]!.trim()) answers[n.key] = r[n.key]!.trim().slice(0, 2000);
  }
  setGoal(goalId, { answers_json: JSON.stringify(answers), last_asked: null });
  await advanceSetup(goalId);
}

/* ── Runs ───────────────────────────────────────────────── */

/** Books the next run. A job with an exact time waits for it; an older one, or one with no time, starts now. */
export function start(g: GoalRow) {
  const plan = planOf(g), zone = zoneOfPlan(g, plan);
  if (plan.when?.type === 'email') { setGoal(g.id, { status: 'running', next_run_at: null, last_asked: null }); watchMail(); return; }
  const next = plan.when ? nextTime(plan.when, zone) : now();
  // Resumed after its time has passed: there is nothing left to do.
  setGoal(g.id, { status: next ? 'running' : 'done', next_run_at: next, last_asked: null });
  if (next) enqueue('goal.run', { goalId: g.id }, { delaySeconds: Math.max(0, (Date.parse(next) - Date.now()) / 1000) });
}

const LATE_MS = 3 * 3600_000;
/** Books the run after this one, or returns false if this was the last. */
function bookNext(g: GoalRow): boolean {
  const plan = planOf(g);
  const next = plan.when ? nextTime(plan.when, zoneOfPlan(g, plan)) : new Date(Date.now() + CADENCE_S[plan.cadence] * 1000).toISOString();
  setGoal(g.id, { next_run_at: next });
  if (next) enqueue('goal.run', { goalId: g.id }, { delaySeconds: (Date.parse(next) - Date.now()) / 1000 });
  return !!next;
}

/** One run. A reminder is just sent; anything else is an ordinary task with the job's plan, answers and memory. */
async function runGoal(goalId: string, scheduled: boolean) {
  const g = getGoal(goalId);
  if (!g || g.status !== 'running') return;
  const plan = planOf(g), was = g.next_run_at;
  // Only the times the user said yes to: never "now", and never made up for later.
  if (plan.check_in) { if (scheduled && was) { bookNext(g); await runCheckIn(g, was); } return; }
  const more = !scheduled || bookNext(g);
  // The computer was off at the time: a repeating job waits for its next turn, a one-time job is still worth doing.
  const late = scheduled && !!was && Date.now() - Date.parse(was) > LATE_MS;
  if (late && more && plan.when) return;

  // Before a date: only when something is coming up that hasn't been mentioned yet.
  let due: string[] = [];
  if (plan.when?.type === 'before') {
    const soon = dueSoon(g.user_id, plan.when.days, plan.when.kinds, plan.when.names).filter((k) => run('INSERT OR IGNORE INTO kv (key, value) VALUES (?, ?)', `due:${g.id}:${k.id}:${k.date}`, now()).changes === 1);
    if (!soon.length) return;
    due = soon.map(line);
  }
  run('UPDATE goals SET runs = runs + 1, last_run_at = ?, updated_at = ? WHERE id = ?', now(), now(), goalId);
  if (plan.reply) {
    await checkReply(g, plan.reply);
    if (!more) setGoal(goalId, { status: 'done' });
    return;
  }
  if (plan.say) {
    const said = due.length ? due.join('\n') : plan.say;
    if (!more) setGoal(goalId, { status: 'done' });
    await remind(g, plan, `${said}${late ? ` (I'm late with this: it was for ${sayTime(was!, zoneOf(getUser(g.user_id)!))}.)` : ''}`);
    return;
  }
  const changes = [...takeChanges(goalId), ...takeMail(goalId), ...due];
  const task = createTask({ userId: g.user_id, prompt: [`Goal run: ${g.title}`, ...changes.map((c) => `Changed: ${c}`)].join('\n'), source: 'goal', deliver: 'sms' });
  run('INSERT INTO goal_links (goal_id, kind, ref_id) VALUES (?,?,?)', goalId, 'run', task.id);
}

/** Sends a reminder the way they asked for it. The time was theirs, so quiet hours don't hold it back. */
async function remind(g: GoalRow, plan: GoalPlan, text: string) {
  const user = getUser(g.user_id)!;
  const task = logDone({ userId: g.user_id, prompt: `Goal run: ${g.title}`, spoken: text });
  run('INSERT INTO goal_links (goal_id, kind, ref_id) VALUES (?,?,?)', g.id, 'run', task);
  if (plan.by_call && callMode(user) !== 'never' && user.phone_verified_at && await placeCall({ userId: user.id, purpose: 'report', taskId: task }).then(() => true, () => false)) return;
  await messageUser(g.user_id, `Agent-O-Phone: ${text}`, { subject: `Reminder: ${g.title}` });
}

const mailKey = (goalId: string) => `mail-new:${goalId}`;
function takeMail(goalId: string): string[] {
  const v = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', mailKey(goalId))?.value;
  run('DELETE FROM kv WHERE key = ?', mailKey(goalId));
  return v ? (JSON.parse(v) as string[]) : [];
}

export const goalForTask = (taskId: string) => {
  const l = one<{ goal_id: string }>("SELECT goal_id FROM goal_links WHERE kind = 'run' AND ref_id = ?", taskId);
  return l ? getGoal(l.goal_id) : undefined;
};
export const linkApproval = (goalId: string, approvalId: string) => run('INSERT OR IGNORE INTO goal_links (goal_id, kind, ref_id) VALUES (?,?,?)', goalId, 'approval', approvalId);

/** Approvals from goals still waiting for the user's yes, oldest first. */
export const pendingReviews = (userId: string) => all<{ id: string }>(
  `SELECT a.id FROM approvals a JOIN goal_links l ON l.kind = 'approval' AND l.ref_id = a.id
   WHERE a.user_id = ? AND a.status = 'pending' AND a.expires_at > ? ORDER BY a.created_at`, userId, now()).map((r) => r.id);

/** After a run: remember what was done, then send one message with the result and anything that needs a yes. */
export async function afterGoalRun(goalId: string, taskId: string, r: { spoken: string; notes?: string[]; important?: boolean }) {
  const g = getGoal(goalId);
  if (!g) return;
  const memory = [...memoryOf(g), ...(r.notes ?? [])].slice(-200);
  setGoal(goalId, { memory_json: JSON.stringify(memory) });
  const waiting = pendingReviews(g.user_id).length, plan = planOf(g);
  // It had only one run, and this was it.
  if (g.status === 'running' && plan.when && plan.when.type !== 'email' && !g.next_run_at) setGoal(goalId, { status: 'done' });
  // One message with the news and what needs a yes. A run that found nothing new stays quiet.
  if (waiting || r.notes?.length || r.important || plan.report === 'always' || plan.when?.type === 'once') await reachOut(g.user_id, { lead: `"${g.title}": ${r.spoken}`.slice(0, 900) }).catch((e) => console.error('[goal] message failed:', (e as Error).message));
  taskEvent(taskId, 'note', waiting ? `${waiting} waiting for your yes` : 'Nothing needed your approval');
}

/* ── Commands from the user ─────────────────────────────── */

const COMMAND = /^\s*(stop|pause|resume|status)\b[\s:,-]*(.*)$/i;

/** STOP / PAUSE / RESUME / STATUS, optionally followed by part of a goal's title. Returns the reply, or null. */
export function goalCommand(userId: string, text: string): string | null {
  const m = COMMAND.exec(text);
  if (!m) return null;
  const verb = m[1]!.toLowerCase();
  const target = m[2]!.trim().toLowerCase();
  const goals = all<GoalRow>("SELECT * FROM goals WHERE user_id = ? AND status NOT IN ('stopped','done') ORDER BY created_at DESC", userId);
  if (verb === 'status') {
    if (!goals.length) return 'You have no active goals or reminders. Tell me one, like "remind me to pay rent on the 1st".';
    const zone = zoneOf(getUser(userId)!);
    return goals.map((g) => `• ${g.title}: ${g.status.replace('_', ' ')}${g.next_run_at && g.status === 'running' ? `, next ${sayTime(g.next_run_at, zone)}` : ''}`).join('\n');
  }
  const chosen = target ? goals.filter((g) => g.title.toLowerCase().includes(target)) : goals;
  // "Stop by the store for milk" isn't a command: words that match no goal mean it's an ordinary message.
  if (!chosen.length) return target ? null : 'You have no active goals.';
  for (const g of chosen) setGoalStatus(g.id, verb === 'stop' ? 'stopped' : verb === 'pause' ? 'paused' : 'running');
  const names = chosen.map((g) => `"${g.title}"`).join(', ');
  return verb === 'stop' ? `Stopped ${names}. Nothing more will happen for ${chosen.length > 1 ? 'them' : 'it'}.`
    : verb === 'pause' ? `Paused ${names}. Reply RESUME to continue.` : `Resumed ${names}.`;
}

export function setGoalStatus(goalId: string, status: GoalStatus) {
  const g = getGoal(goalId);
  if (!g || g.status === status) return;
  if (['stopped', 'done'].includes(g.status)) return; // over for good
  if (status === 'running' && g.status === 'setting_up') return; // setup decides when it starts
  if (status === 'running') start(g);
  else setGoal(goalId, { status, next_run_at: null });
  // What it had prepared stays in the dashboard, but Agent-O-Phone stops asking about it.
  if (status === 'stopped') for (const l of all<{ ref_id: string }>("SELECT ref_id FROM goal_links WHERE goal_id = ? AND kind = 'approval'", goalId)) hold(l.ref_id);
  if (status === 'stopped') dropAsk(planOf(g).check_in?.asked);
  if (planOf(g).watch.length) syncWatches(goalId);
}

/** Changes a job the way the user asked, e.g. "move it to 10 pm" or "also look in Berlin". Returns what it does now, or null. */
export async function changeGoal(goalId: string, instruction: string): Promise<string | null> {
  const g = getGoal(goalId);
  if (!g || ['stopped', 'done'].includes(g.status)) return null;
  const user = getUser(g.user_id)!, plan = planOf(g);
  if (plan.check_in) return changeCheckIn(goalId, instruction);
  const r = await chatJson<Partial<GoalPlan>>('smart', [
    { role: 'system', content: `You change a planned job of Agent-O-Phone, a personal assistant, the way the user asks. Return the whole plan as JSON with the same keys and only the requested change. Keep every "key" in "needs".\n${clockFor(user)}\nThe plan has: ${PLAN_RULES}` },
    { role: 'user', content: `Plan: ${JSON.stringify(plan)}\nChange: ${instruction.slice(0, 1000)}` },
  ], 1500);
  const next = readPlan(r, user);
  if (!next) return null;
  setGoal(goalId, { title: next.title, plan_json: JSON.stringify({ ...next, recipe: plan.recipe, reply: plan.reply }) });
  if (plan.watch.length || next.watch.length) syncWatches(goalId);
  const changed = getGoal(goalId)!;
  if (g.status === 'setting_up') await advanceSetup(goalId);
  else if (g.status === 'running' && JSON.stringify(plan.when) !== JSON.stringify(next.when)) start(changed);
  return `"${next.title}"${next.when ? `, ${sayWhen(next.when, zoneOf(user))}` : ''}${next.say ? `: "${next.say}"` : ''}`;
}

/** Runs now, outside the schedule (dashboard "Run now"). */
export function runGoalNow(goalId: string) { enqueue('goal.run', { goalId, manual: true }); }

/* ── Jobs ───────────────────────────────────────────────── */

export function registerGoalJobs() {
  registerCheckInJobs();
  registerWatchJobs(getGoal, (g) => planOf(g).watch);
  registerJob('goal.run', async ({ goalId, manual }) => {
    const g = getGoal(goalId);
    // A scheduled run fires only when due, so resuming or "run now" never doubles the schedule.
    if (!manual && g?.next_run_at && g.next_run_at > now()) return;
    await runGoal(goalId, !manual);
  });
  /** Every few minutes: has an email arrived that a job waits for? */
  registerJob('mail.poll', async () => {
    const waiting = all<GoalRow>("SELECT * FROM goals WHERE status = 'running' AND json_extract(plan_json, '$.when.type') = 'email'");
    for (const g of waiting) {
      const w = planOf(g).when;
      if (w?.type !== 'email') continue;
      const fresh = await mailSince(g.user_id, g.id, w).catch((e) => { console.error('[mail.poll]', (e as Error).message); return []; });
      if (!fresh.length) continue;
      run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', mailKey(g.id), JSON.stringify(fresh));
      enqueue('goal.run', { goalId: g.id, manual: true });
    }
    if (waiting.length) watchMail();
  });
}

export const appsLabel = (plan: GoalPlan) => plan.apps.map(appName).join(', ');
