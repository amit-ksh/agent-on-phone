/** The one interface every screen talks to. Mock today; HTTP (same shape) when the backend lands. */
import type { ActivityEvent, Agent, AppInfo, Approval, Billing, Checkout, EventKind, Job, JobAction, JobDetail, Knows, Me, Page, PhoneStep, PushState, Rules, Stats, StoredFile, Task } from './types.ts';
import type { Tier } from '@pah/ui';

export type LiveEvent =
  | { type: 'approval'; approval: Approval; isNew?: boolean }
  | { type: 'task'; task: Task }
  /** One more step of a task that is being worked on. */
  | { type: 'step'; taskId: string; text: string; tool: boolean }
  | { type: 'activity'; event: ActivityEvent }
  | { type: 'app'; app: AppInfo; connected?: boolean }
  /** The server only says that something changed; the hooks refetch. */
  | { type: 'refresh'; scope: 'approvals' | 'tasks' | 'all' };

export interface DataSource {
  kind: 'mock' | 'http';
  /** Before signing in: how to reach Agent-O-Phone, and whether new people can join. */
  welcome(): Promise<{ number: string | null; whatsapp: string | null; open: boolean }>;
  startSignIn(phone: string, via: 'message' | 'call'): Promise<void>;
  confirmSignIn(phone: string, code: string): Promise<void>;
  signOut(): Promise<void>;
  subscribe(listener: (e: LiveEvent) => void): () => void;
  me(): Promise<Me>;
  updateMe(patch: Partial<Me>): Promise<Me>;
  /** Changing the number takes a code from the current phone, then one from the new phone. */
  startPhoneChange(phone: string, via: 'message' | 'call'): Promise<PhoneStep>;
  confirmPhoneChange(code: string): Promise<PhoneStep | 'done'>;
  /** Notifications on this device when something needs a yes. */
  push(): Promise<PushState>;
  setPush(on: boolean): Promise<PushState>;
  /** Saves a copy of everything Agent-O-Phone keeps about the user as a file. */
  exportData(): Promise<void>;
  /** Deletes the account for good. 'code_needed' until the code from the phone was entered. */
  deleteAccount(): Promise<'deleted' | 'code_needed'>;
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
  pauseAgent(id: string, paused: boolean): Promise<void>;
  revokeAgent(id: string): Promise<void>;
  jobs(): Promise<Job[]>;
  job(id: string): Promise<JobDetail>;
  /** Returns what a change made of it, in words. */
  jobAction(id: string, action: JobAction, text?: string): Promise<string | void>;
  knows(): Promise<Knows>;
  editKnown(id: string, patch: { name: string; amount: number | null; date: string | null; onList: boolean }): Promise<void>;
  /** Forgets something Agent-O-Phone knows or learned. */
  forget(id: string): Promise<void>;
  rules(): Promise<Rules>;
  /** 'code_needed' when the change gives Agent-O-Phone more freedom and no code was entered yet. */
  saveRules(patch: Partial<Rules>): Promise<'saved' | 'code_needed'>;
  billing(): Promise<Billing>;
  startCheckout(): Promise<Checkout>;
  /** Asks the server, which asks Paddle. True once Pro is on. */
  checkPayment(transactionId: string): Promise<boolean>;
  /** The address of Paddle's page to change the card or cancel. */
  billingPortal(): Promise<string>;
  invoice(id: string): Promise<string>;
}
