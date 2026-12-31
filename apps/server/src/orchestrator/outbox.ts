import { all, now, one, run } from '../db/index.ts';
import { enqueueOnce, registerJob } from '../jobs/queue.ts';
import { holdFor } from '../core/quiet.ts';
import { getUser } from '../core/users.ts';
import { messageUser } from '../notify/index.ts';

/** Results are collected for a few seconds, so approving five things brings one message back, not five. */
export function tell(userId: string, text: string) {
  run('INSERT INTO outbox (user_id, text) VALUES (?,?)', userId, text);
  enqueueOnce('reach.tell', { userId }, { delaySeconds: 5 });
}

export function registerOutboxJobs() {
  registerJob('reach.tell', async ({ userId }) => {
    // Wait while other approved actions are still running, but never longer than a minute.
    const oldest = one<{ at: string }>('SELECT MIN(created_at) at FROM outbox WHERE user_id = ? AND sent_at IS NULL', userId)?.at;
    if (!oldest) return;
    const minuteAgo = new Date(Date.now() - 60_000).toISOString();
    const busy = one(`SELECT 1 FROM approvals WHERE user_id = ? AND tier != 'low' AND status IN ('approved','edited') AND decided_at > ?
      AND (execution_json IS NULL OR json_extract(execution_json, '$.status') = 'running')`, userId, minuteAgo);
    if (busy && oldest > minuteAgo) { enqueueOnce('reach.tell', { userId }, { delaySeconds: 3 }); return; }
    const quiet = holdFor(getUser(userId)!);
    if (quiet) { enqueueOnce('reach.tell', { userId }, { delaySeconds: quiet }); return; }
    const rows = all<{ id: number; text: string }>('SELECT id, text FROM outbox WHERE user_id = ? AND sent_at IS NULL ORDER BY id LIMIT 12', userId);
    // Marked first: a repeated result is worse than one that's only in the dashboard.
    for (const r of rows) run('UPDATE outbox SET sent_at = ? WHERE id = ?', now(), r.id);
    if (rows.length === 12) enqueueOnce('reach.tell', { userId }, { delaySeconds: 5 });
    await messageUser(userId, `Agent-O-Phone:${rows.length > 1 ? '\n' : ' '}${rows.map((r) => r.text).join('\n')}`.slice(0, 1500), { subject: rows.length > 1 ? 'What I did' : rows[0]!.text.slice(0, 80) });
  });
}
