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
export interface Task { id: string; prompt: string; status: TaskStatus; source: 'web' | 'call' | 'sms' | 'whatsapp' | 'email' | 'agent'; steps: string[]; reply?: string; createdAt: string; approvalId?: string }

export type EventKind = 'approval' | 'call' | 'executed' | 'failed' | 'task' | 'app' | 'sms';
export interface ActivityEvent { id: string; kind: EventKind; title: string; detail?: string; at: string; agent?: string }

export interface AppInfo { slug: string; name: string; group: string; connected: boolean; account?: string; usedToday?: number; pendingLink?: { via: 'sms' | 'whatsapp'; expiresAt: string } }

export interface Agent { id: string; name: string; kind: 'mcp' | 'rest' | 'builtin'; keyPrefix: string; lastUsed?: string; approvals7d: number; allowedApps: string[] | 'all'; maxAutoTier: Tier; paused: boolean }

export type Preset = 'cautious' | 'balanced' | 'custom';
export interface Me {
  name: string; assistantName: string; email: string; phone: string; phoneVerified: boolean; assistantNumber: string; reachVia: 'sms' | 'whatsapp';
  preset: Preset; pausedUntil?: string; /** When kerr may phone: only if it matters, for every approval, or never. */
  calls: 'smart' | 'always' | 'never'; quietHours?: { from: string; to: string };
  /** 'auto' follows the language they write in; `languageNow` is the one in use. */
  language: string; languageNow: string; languages: Array<{ code: string; name: string; calls: boolean }>;
  receipts: boolean;
}

/** One of the user's own files, for emails and forms. */
export interface StoredFile { id: string; name: string; size: number; source: 'whatsapp' | 'dashboard' | 'googledrive'; createdAt: string }
/** Where the code for a number change went: the current number first, then the new one. */
export interface PhoneStep { step: 'current' | 'new'; ending: string }

export interface Plan { id: 'free' | 'pro' | 'team'; name: string; price: string; calls: number; apps: number | 'all' }
export interface Billing {
  plan: Plan; renewsAt: string; card?: { brand: string; last4: string };
  usage: { calls: number; minutes: number; tasks: number; sms: number; periodStart: string; periodEnd: string };
  invoices: Array<{ id: string; date: string; amount: string; status: 'paid' | 'open' }>;
}

export interface Stats { waiting: number; approvedToday: number; callsToday: number; avgDecisionSecs: number; byDay: Array<{ label: string; value: number }> }

export interface Page<T> { items: T[]; next?: string }

export type GoalStatus = 'setting_up' | 'running' | 'paused' | 'stopped';
export interface Goal {
  id: string; title: string; request: string; status: GoalStatus; cadence: 'hourly' | 'daily' | 'weekly'; runs: number;
  nextRunAt?: string; lastRunAt?: string; createdAt: string; apps: string[]; eachRun: string;
  needs: Array<{ question: string; answered: boolean }>; notes: string[]; waiting: number;
  /** Pages or searches kerr keeps an eye on; a change starts a run early. */
  watching: string[];
}
/** Everything about one goal, for its dialog. */
export interface GoalDetail {
  stopWhen?: string; answers: Array<{ question: string; answer?: string }>; notes: string[]; approvals: Approval[];
  runs: Array<{ id: string; status: TaskStatus; at: string; result?: string }>;
}
export type GoalAction = 'pause' | 'resume' | 'stop' | 'run';
