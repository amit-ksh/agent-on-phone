import type { FastifyInstance } from 'fastify';
import { approvalView, getApproval } from '../approvals/engine.ts';
import { isUnlocked } from '../approvals/dashboard.ts';
import { paddle } from '../billing/paddle.ts';
import { billingOn, planOf, subscriptionOf } from '../billing/plan.ts';
import { all, audit, one, run, tx } from '../db/index.ts';
import { OWNED } from '../db/ownership.ts';
import { stopWatching } from '../goals/watches.ts';
import { apps } from '../integrations/apps.ts';
import { enqueue, registerJob } from '../jobs/queue.ts';
import { sayGoodbye } from '../notify/index.ts';
import { ApiError } from './errors.ts';
import { getUser, OWNER_ID } from './users.ts';

/**
 * A person's own data: a copy of everything, and deleting all of it.
 *
 * Deleting takes a code from their phone, because reaching the dashboard isn't proof of being them. It happens at once.
 * Only the audit log stays (it can't be changed by design): under a random account number, when things were decided.
 */

const json = (s: unknown) => { try { return typeof s === 'string' ? JSON.parse(s) as unknown : s ?? null; } catch { return s; } };

/** Everything Agent-O-Phone keeps about someone, in plain names. Never keys, codes or anything that opens something. */
export function exportAccount(userId: string) {
  const u = getUser(userId)! as unknown as Record<string, unknown>;
  const rows = (sql: string) => all(sql, userId);
  const s = subscriptionOf(userId);
  return {
    exported_at: new Date().toISOString(),
    profile: {
      name: u.name, assistant_name: u.assistant_name, phone: u.phone, email: u.email, time_zone: u.timezone, language: u.language, joined_at: u.created_at, agreed_to: json(u.consent_json),
      safety: u.safety_preset, quiet_hours: json(u.quiet_hours_json), never_call: !!u.sms_only, always_call: !!u.always_call, rules: json(u.rules_json),
    },
    plan: { name: planOf(userId).name, status: s?.status ?? null, renews_at: s?.renews_at ?? null, ends_at: s?.ends_at ?? null },
    what_it_knows: rows('SELECT id, kind, name, amount_cents, currency, due_on, repeats, on_list on_shopping_list, details_json details, source, status, created_at FROM records WHERE user_id = ? ORDER BY created_at').map((r) => ({ ...r, details: json(r.details) })),
    what_happened: rows('SELECT record_id, what, on_day, amount_cents, currency, qty FROM record_events WHERE user_id = ? ORDER BY id'),
    jobs: rows('SELECT title, request, status, plan_json plan, answers_json answers, memory_json notes, next_run_at, last_run_at, runs, created_at FROM goals WHERE user_id = ? ORDER BY created_at').map((g) => ({ ...g, plan: json(g.plan), answers: json(g.answers), notes: json(g.notes) })),
    tasks: all<{ id: string; result: unknown }>('SELECT id, source, prompt, status, result_json result, created_at FROM tasks WHERE user_id = ? ORDER BY created_at', userId)
      .map((t) => ({ ...t, result: json(t.result), steps: all('SELECT kind, message, created_at FROM task_events WHERE task_id = ? ORDER BY id', t.id) })),
    approvals: all<{ id: string }>('SELECT id FROM approvals WHERE user_id = ? ORDER BY created_at', userId).map((a) => approvalView(getApproval(a.id)!)),
    calls: rows('SELECT direction, purpose, status, outcome, duration_s, transcript_json transcript, created_at FROM calls WHERE user_id = ? ORDER BY created_at').map((c) => ({ ...c, transcript: json(c.transcript) })),
    recent_chat: rows('SELECT role, text, channel, created_at FROM chat WHERE user_id = ? ORDER BY id'),
    emails: rows('SELECT direction, counterparty, subject, body, created_at FROM messages WHERE user_id = ? ORDER BY created_at'),
    files: rows('SELECT name, mime type, size, source, text, created_at FROM files WHERE user_id = ? ORDER BY created_at'),
    ways_of_working: rows('SELECT title, use_for, steps, created_at FROM recipes WHERE user_id = ? ORDER BY created_at'),
    agents: rows('SELECT name, status, created_at FROM agents WHERE user_id = ? ORDER BY created_at'),
    devices_with_notifications: rows('SELECT seen_at last_opened FROM push_devices WHERE user_id = ? ORDER BY seen_at'),
    activity: rows('SELECT event, channel, created_at FROM audit_log WHERE user_id = ? ORDER BY id'),
  };
}

export async function deleteAccount(userId: string, unlockToken: unknown) {
  const user = getUser(userId)!;
  if (userId === OWNER_ID) throw new ApiError(409, 'owner', "This account runs the server, so it can't be deleted here. Stop the server and remove its database instead.");
  if (!isUnlocked(userId, unlockToken)) throw new ApiError(401, 'unlock_required', 'Enter the code from your phone first.');
  // The money first: if the payments can't be stopped, nothing is deleted, or they'd go on with nobody to stop them.
  const s = subscriptionOf(userId);
  if (s && s.status !== 'canceled') {
    try { if (!billingOn()) throw new Error('billing is off'); await paddle().cancel(s.subscription_id); }
    catch (e) { console.error('[account] could not stop payments:', (e as Error).message); throw new ApiError(502, 'not_cancelled', "I couldn't stop your Pro payments, so nothing was deleted. Please try again in a few minutes."); }
  }
  const watches = all<{ id: string }>('SELECT w.monitor_id id FROM goal_watches w JOIN goals g ON g.id = w.goal_id WHERE g.user_id = ?', userId).map((w) => w.id);
  tx(() => {
    run('PRAGMA defer_foreign_keys = ON'); // rows point at each other, and all of them go
    // Notes kept by key are named after the person or one of their things.
    const ids = [userId, ...['tasks', 'approvals', 'calls', 'goals'].flatMap((t) => all<{ id: string }>(`SELECT id FROM ${t} WHERE user_id = ?`, userId).map((r) => r.id))];
    run('DELETE FROM kv WHERE EXISTS (SELECT 1 FROM json_each(?) j WHERE instr(kv.key, j.value)) OR instr(value, ?) OR key IN (?, ?)', JSON.stringify(ids), userId, `signin:${user.phone}`, `phone-change:${userId}`);
    run('DELETE FROM jobs WHERE user_id = ? OR EXISTS (SELECT 1 FROM json_each(?) j WHERE instr(jobs.payload_json, j.value))', userId, JSON.stringify(ids));
    for (const t of ['goal_links', 'goal_watches']) run(`DELETE FROM ${t} WHERE goal_id IN (SELECT id FROM goals WHERE user_id = ?)`, userId);
    for (const t of OWNED) run(`DELETE FROM ${t} WHERE user_id = ?`, userId); // keys and steps go with their agents and tasks
    run('DELETE FROM signups WHERE phone = ?', user.phone);
    run('DELETE FROM users WHERE id = ?', userId);
  });
  audit({ userId, event: 'account.deleted', actor: 'user', channel: 'dashboard' });
  // Sign-ins kept by others are removed in the background, and tried again if one of them is down.
  enqueue('account.cleanup', { account: userId, watches }, { maxAttempts: 10 });
  void sayGoodbye(user);
}

export function registerAccountJobs() {
  registerJob('account.cleanup', async ({ account, watches }: { account: string; watches: string[] }) => {
    if (one('SELECT 1 FROM users WHERE id = ?', account)) return;
    if (apps().configured) for (const c of await apps().connections(account)) await apps().disconnect(account, c.id);
    for (const id of watches) await stopWatching(id);
  });
}

/** Part of the signed-in dashboard API, so `req.userId` is always the person themselves. */
export function accountRoutes(api: FastifyInstance, answer: (reply: never, fn: () => unknown) => unknown, signOut: (req: never, reply: never) => void) {
  api.get('/account/export', async (req, reply) => reply.header('content-disposition', `attachment; filename="agent-o-phone-${new Date().toISOString().slice(0, 10)}.json"`).header('cache-control', 'no-store')
    .type('application/json').send(JSON.stringify(exportAccount(req.userId), null, 2)));
  api.post('/account/delete', async (req, reply) => answer(reply as never, async () => {
    await deleteAccount(req.userId, req.headers['x-approval-unlock']);
    signOut(req as never, reply as never);
  }));
}
