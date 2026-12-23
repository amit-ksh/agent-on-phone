/** The one interface every screen talks to. Mock today; HTTP (same shape) when the backend lands. */
import type { ActivityEvent, Agent, AppInfo, Approval, Billing, EventKind, Goal, GoalAction, GoalDetail, Me, Page, PhoneStep, Plan, Stats, StoredFile, Task } from './types.ts';
import type { Tier } from '@pah/ui';

export type LiveEvent =
  | { type: 'approval'; approval: Approval; isNew?: boolean }
  | { type: 'task'; task: Task }
  | { type: 'activity'; event: ActivityEvent }
  | { type: 'app'; app: AppInfo; connected?: boolean }
  /** The server only says that something changed; the hooks refetch. */
  | { type: 'refresh'; scope: 'approvals' | 'tasks' | 'all' };

export interface DataSource {
  kind: 'mock' | 'http';
  subscribe(listener: (e: LiveEvent) => void): () => void;
  me(): Promise<Me>;
  updateMe(patch: Partial<Me>): Promise<Me>;
  /** Changing the number takes a code from the current phone, then one from the new phone. */
  startPhoneChange(phone: string, via: 'message' | 'call'): Promise<PhoneStep>;
  confirmPhoneChange(code: string): Promise<PhoneStep | 'done'>;
  files(): Promise<StoredFile[]>;
  addFile(file: File): Promise<StoredFile>;
  deleteFile(id: string): Promise<void>;
  stats(): Promise<Stats>;
  approvals(filter?: { status?: 'waiting' | 'decided' | 'all'; q?: string; tier?: Tier }): Promise<Approval[]>;
  callMe(approvalId: string): Promise<void>;
  /** Rings the user now: 'intake' to give a task by voice, 'test' to check the line. */
  ringMe(purpose: 'intake' | 'test'): Promise<void>;
  cancelApproval(approvalId: string): Promise<void>;
  /** Approves exactly the version with this hash. 'code_needed' means a phone code has to unlock approving first. */
  approve(approvalId: string, hash: string): Promise<'approved' | 'code_needed'>;
  /** Sends the unlock code to the user's phone. */
  sendUnlockCode(): Promise<void>;
  /** Unlocks approving in this tab for a few minutes. */
  unlock(code: string): Promise<void>;
  editApproval(approvalId: string, hash: string, fields: Record<string, string>): Promise<void>;
  tasks(): Promise<Task[]>;
  createTask(prompt: string): Promise<Task>;
  activity(cursor?: string, kind?: EventKind): Promise<Page<ActivityEvent>>;
  apps(): Promise<AppInfo[]>;
  connectApp(slug: string, via: 'browser' | 'sms' | 'whatsapp'): Promise<{ url?: string }>;
  disconnectApp(slug: string): Promise<void>;
  agents(): Promise<Agent[]>;
  createAgent(name: string, kind: Agent['kind']): Promise<{ agent: Agent; key: string }>;
  updateAgent(id: string, patch: Partial<Agent>): Promise<Agent>;
  revokeAgent(id: string): Promise<void>;
  goals(): Promise<Goal[]>;
  goal(id: string): Promise<GoalDetail>;
  createGoal(request: string): Promise<{ id: string }>;
  goalAction(id: string, action: GoalAction): Promise<void>;
  billing(): Promise<Billing>;
  changePlan(plan: Plan['id']): Promise<Billing>;
}
