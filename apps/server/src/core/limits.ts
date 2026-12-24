import { config } from '../config.ts';
import { one } from '../db/index.ts';
import { ApiError } from './errors.ts';
import { OWNER_ID } from './users.ts';

/** What one person can use in a day. Everyone shares one phone number, one AI budget and one server. */
const dayAgo = () => new Date(Date.now() - 24 * 3600_000).toISOString();
const count = (sql: string, ...p: unknown[]) => one<{ n: number }>(sql, ...p)!.n;

/** Throws when a user has given kerr as many tasks as fit in a day. Runs of their own planned jobs don't count. */
export function checkTasks(userId: string) {
  if (userId === OWNER_ID) return;
  if (count("SELECT COUNT(*) n FROM tasks WHERE user_id = ? AND source != 'goal' AND created_at > ?", userId, dayAgo()) >= config.USER_DAILY_TASKS) {
    throw new ApiError(429, 'daily_limit', `That's ${config.USER_DAILY_TASKS} things in one day, which is the most I can do for you now. Ask me again tomorrow.`);
  }
}
export const callsLeft = (userId: string) => userId === OWNER_ID || count("SELECT COUNT(*) n FROM calls WHERE user_id = ? AND direction = 'outbound' AND purpose != 'business' AND created_at > ?", userId, dayAgo()) < config.USER_DAILY_CALLS;

export const userCount = () => count('SELECT COUNT(*) n FROM users');
/** Whether someone new can join. */
export const canJoin = () => config.SIGNUPS === 'open' && userCount() < config.MAX_USERS;
