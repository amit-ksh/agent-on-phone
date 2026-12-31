import { config } from '../config.ts';
import { one } from '../db/index.ts';
import { ApiError } from './errors.ts';
import { OWNER_ID } from './users.ts';
import { billingOn, isPro, PLANS, planOf, upgradeHint } from '../billing/plan.ts';

/** What one person can use in a day. Everyone shares one phone number, one AI budget and one server. */
const dayAgo = () => new Date(Date.now() - 24 * 3600_000).toISOString();
const count = (sql: string, ...p: unknown[]) => one<{ n: number }>(sql, ...p)!.n;

/** Throws when a user has given Agent-O-Phone as many tasks as fit in a day. Runs of their own planned jobs don't count. */
export function checkTasks(userId: string) {
  if (userId === OWNER_ID) return;
  const most = config.USER_DAILY_TASKS * planOf(userId).more;
  if (count("SELECT COUNT(*) n FROM tasks WHERE user_id = ? AND source != 'goal' AND created_at > ?", userId, dayAgo()) >= most) {
    throw new ApiError(429, 'daily_limit', `That's ${most} things in one day, which is the most I can do for you now. Ask me again tomorrow.${upgradeHint(userId)}`);
  }
}
/** Calls Agent-O-Phone makes to someone else for the user. They have limits of their own and aren't calls to the user. */
export const TO_OTHERS = "purpose IN ('business','check_in')";
const CALLS = `SELECT COUNT(*) n FROM calls WHERE user_id = ? AND direction = 'outbound' AND NOT ${TO_OTHERS} AND created_at > ?`;
const MONTH_MS = 30 * 24 * 3600_000;
/** Calls in a day, and in a month of their plan. */
export const callsLeft = (userId: string) => userId === OWNER_ID || (count(CALLS, userId, dayAgo()) < config.USER_DAILY_CALLS * (isPro(userId) ? 2 : 1)
  && (!billingOn() || count(CALLS, userId, new Date(Date.now() - MONTH_MS).toISOString()) < planOf(userId).calls));

/** How many people Agent-O-Phone phones regularly for one user (goals/checkins.ts). */
export const peopleToCall = (userId: string) => (userId === OWNER_ID || !billingOn() ? PLANS.pro.people : planOf(userId).people);

/** Gmail, Calendar, Drive and the rest of Google are one account to people, so they count as one app. */
const accountOf = (app: string) => (app === 'gmail' || app.startsWith('google') ? 'google' : app);

/** Throws when connecting one more app is more than the plan allows. */
export function checkApps(userId: string, app: string, connected: string[]) {
  const { apps, name } = planOf(userId), have = new Set(connected.map(accountOf));
  if (userId === OWNER_ID || !billingOn() || apps === null || have.has(accountOf(app)) || have.size < apps) return;
  throw new ApiError(402, 'plan_limit', `The ${name} plan connects ${apps} apps, and you have ${have.size}. All of Google counts as one. Disconnect one first, or get Pro for all of them.${upgradeHint(userId)}`);
}

export const userCount = () => count('SELECT COUNT(*) n FROM users');
/** Whether someone new can join. */
export const canJoin = () => config.SIGNUPS === 'open' && userCount() < config.MAX_USERS;
