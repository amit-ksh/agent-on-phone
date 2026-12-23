export const APPROVAL_STATUSES = ['pending', 'calling', 'approved', 'edited', 'cancelled', 'expired', 'failed'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const TASK_STATUSES = ['queued', 'running', 'waiting_approval', 'waiting_connection', 'waiting_answer', 'done', 'failed', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TERMINAL_APPROVAL: ReadonlySet<ApprovalStatus> = new Set(['approved', 'edited', 'cancelled', 'expired', 'failed']);

/** Allowed approval transitions. Anything else is a bug and is rejected by the engine. */
export const APPROVAL_TRANSITIONS: Record<ApprovalStatus, readonly ApprovalStatus[]> = {
  // Straight from pending: approved in the dashboard with a code from the user's phone.
  pending: ['calling', 'approved', 'edited', 'cancelled', 'expired', 'failed'],
  calling: ['pending', 'approved', 'edited', 'cancelled', 'expired', 'failed'],
  approved: [],
  edited: [],
  cancelled: [],
  expired: [],
  failed: [],
};

export function canTransition(from: ApprovalStatus, to: ApprovalStatus): boolean {
  return APPROVAL_TRANSITIONS[from].includes(to);
}
