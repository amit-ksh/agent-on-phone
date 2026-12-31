import type { ApprovalRow } from '../approvals/engine.ts';
import type { TaskRow } from '../agent/tasks.ts';
import type { Rules } from '../core/rules.ts';
import type { User } from '../core/users.ts';
import type { GoalRow } from '../goals/index.ts';
import type { ToolDef } from '../llm/index.ts';

/** What an ability knows about the job it works for. */
export interface Job {
  user: User;
  task: TaskRow;
  /** Set when this is one run of a job that repeats or waits for something. */
  goal?: GoalRow;
  rules: Rules;
  connected: string[];
  /** Everything the user or a tool actually said, to check that addresses and numbers weren't made up. */
  seen: string[];
  searches: number;
}

export type Outcome =
  | { data: unknown }
  /** An action is waiting for the user's yes. Nothing has happened yet. */
  | { asked: Pick<ApprovalRow, 'id'>; note: string }
  | { question: string }
  | { finished: { spoken: string; details: string; notes: string[]; missing?: string } };

/**
 * One thing Agent-O-Phone can do. To teach it something new, add one of these to a file in this folder: the worker, the
 * approvals, the messages and the dashboard need no changes.
 */
export interface Ability {
  tool: ToolDef;
  /** Leaves it out when it can't be used now, e.g. no app is connected. */
  available?(j: Job): boolean | Promise<boolean>;
  /** It has effects outside Agent-O-Phone, so it only ever prepares an approval. */
  acts?: true;
  run(args: Record<string, any>, j: Job): Promise<Outcome>;
}

/** 'https://www.acme.com/careers?x=1' → 'acme.com'. People see what Agent-O-Phone is reading, not its address. */
export const siteName = (url: unknown) => { const s = String(url ?? ''); try { return new URL(/^https?:/.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, ''); } catch { return 'a page'; } };
export const fail = (error: string): Outcome => ({ data: { error } });
/** How long the user has to decide: a one-off job waits 6 hours, a job that runs on its own nearly a day. */
export const timeToDecide = (j: Job) => (j.goal ? 20 : 6) * 3600;
