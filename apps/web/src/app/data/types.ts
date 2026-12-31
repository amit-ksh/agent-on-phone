/** Domain types the dashboard renders. The HTTP source maps server responses into these. */
import type { Tier } from '@pah/ui';

export type ApprovalStatus = 'pending' | 'calling' | 'approved' | 'edited' | 'cancelled' | 'expired' | 'failed' | 'executed';
export interface Approval {
  id: string; summary: string; tier: Tier; status: ApprovalStatus; agent: string; app?: { slug: string; name: string };
  tool?: string; fields: Array<[string, string]>; body?: string; args?: Record<string, unknown>; hash: string; reasons: string[];
  via: string[]; createdAt: string; expiresAt: string; result?: { ok: boolean; text: string };
  /** Plain text fields that can be changed here. Anything nested is changed by voice. */
  editable?: EditableField[];
}

export interface EditableField { key: string; label: string; value: string; long: boolean }

export type TaskStatus = 'queued' | 'running' | 'waiting_approval' | 'waiting_connection' | 'waiting_answer' | 'done' | 'failed' | 'cancelled';
export interface Task { id: string; prompt: string; status: TaskStatus; source: 'web' | 'call' | 'sms' | 'whatsapp' | 'email' | 'agent'; steps: string[]; /** What it is doing at this moment. */ doing?: string; reply?: string; createdAt: string; approvalId?: string }

/** Notifications in this browser: 'install' means the site has to be on the home screen first (iPhone). */
export type PushState = 'on' | 'off' | 'blocked' | 'install' | 'unsupported';

export type EventKind = 'approval' | 'call' | 'executed' | 'failed' | 'task' | 'app' | 'sms';
export interface ActivityEvent { id: string; kind: EventKind; title: string; detail?: string; at: string; agent?: string }

export interface AppInfo { slug: string; name: string; group: string; connected: boolean; /** Worth connecting first, and what for. */ why?: string; account?: string; usedToday?: number; pendingLink?: { via: 'sms' | 'whatsapp'; expiresAt: string } }

export interface Agent { id: string; name: string; kind: 'mcp' | 'rest' | 'builtin'; keyPrefix: string; lastUsed?: string; approvals7d: number; paused: boolean }

export type Preset = 'cautious' | 'balanced' | 'custom';
export interface Me {
  name: string; assistantName: string; email: string; /** Waiting for its owner to open the link we sent. */ pendingEmail?: string; phone: string; phoneVerified: boolean; assistantNumber: string; reachVia: 'sms' | 'whatsapp';
  preset: Preset; pausedUntil?: string; /** When Agent-O-Phone may phone: only if it matters, for every approval, or never. */
  calls: 'smart' | 'always' | 'never'; quietHours?: { from: string; to: string };
  /** 'auto' follows the language they write in; `languageNow` is the one in use. */
  language: string; languageNow: string; languages: Array<{ code: string; name: string; calls: boolean }>;
  receipts: boolean;
}

/** One of the user's own files, for emails and forms. */
export interface StoredFile { id: string; name: string; size: number; source: 'whatsapp' | 'dashboard' | 'googledrive'; createdAt: string }
/** Where the code for a number change went: the current number first, then the new one. */
export interface PhoneStep { step: 'current' | 'new'; ending: string }

export interface Plan { id: 'free' | 'pro'; name: string; price: string; calls: number; apps: number | 'all' }
export interface Billing {
  /** Paid plans can be bought here. */ available: boolean; /** Test mode: no real money. */ test: boolean;
  plan: Plan; pro: Plan; trialDays: number; status?: string; renewsAt?: string; /** Cancelled: Pro lasts until then. */ endsAt?: string; card?: { brand: string; last4: string };
  usage: { calls: number; minutes: number; tasks: number; periodStart: string };
  invoices: Array<{ id: string; date: string; amount: string; status: 'paid' | 'open' }>;
}

/** What Paddle's checkout needs to open. */
export interface Checkout { transactionId: string; clientToken: string; environment: 'sandbox' | 'production' }

export interface Stats { waiting: number; approvedToday: number; callsToday: number; avgDecisionSecs: number; byDay: Array<{ label: string; value: number }> }

export interface Page<T> { items: T[]; next?: string }

export type JobAction = 'run' | 'pause' | 'resume' | 'change' | 'stop';
/** Anything Agent-O-Phone does for the user: a one-time task, a reminder, or something it keeps working on. */
export interface Job {
  id: string; title: string; request: string; group: 'waiting' | 'working' | 'scheduled' | 'done'; status: string; repeats: boolean;
  /** The schedule and the next time, already in plain words; one-time tasks have neither. */
  when?: string; next?: string; /** The same moment as a timestamp, for sorting. */ nextAt?: string; news?: string; /** What it is doing at this moment. */ doing?: string; waiting: number; runs: number; at: string; actions: JobAction[];
}
/** Everything about one job, for its dialog. */
export interface JobDetail {
  does?: string; stopWhen?: string; recipe?: string; answers: Array<{ question: string; answer?: string }>; notes: string[]; uses: string[]; watching: string[];
  steps: string[]; details?: string; approvals: Approval[]; runs: Array<{ id: string; status: TaskStatus; at: string; result?: string }>;
}

export type KnownKind = 'item' | 'bill' | 'subscription' | 'purchase' | 'person' | 'date' | 'document' | 'parcel' | 'place' | 'fact';
/** One thing Agent-O-Phone knows. `facts` are worked out by the server ("due in 3 days"). */
export interface Known {
  id: string; kind: KnownKind; name: string; amount?: string; amountValue?: number; currency?: string; date?: string; days?: number; low: boolean; onList: boolean;
  facts: string[]; details: Record<string, string | number | boolean>; active: boolean; source: string;
}
export interface Knows {
  records: Known[]; spending: Array<{ total: string; lastMonth: string; change?: string; byKind: Record<string, string> }>;
  recipes: Array<{ id: string; title: string; steps: string }>; gaps: Array<{ missing: string; times: number }>;
}
export interface Rules { limit: number; currency: string; readEmail: boolean; never: string[] }
