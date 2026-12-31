import type { FastifyInstance, FastifyReply } from 'fastify';
import { checkAssistantName, type Action } from '@pah/core';
import { config } from '../config.ts';
import { all, audit, one, run } from '../db/index.ts';
import { bus, type BusEvent } from '../events.ts';
import { getUser } from '../core/users.ts';
import { confirmSignIn, endOtherSessions, endSession, sessionCookie, sessionOf, startSignIn, whoIs } from '../core/session.ts';
import { canJoin } from '../core/limits.ts';
import { changeEmail, pendingEmail } from '../core/email.ts';
import { codeToPhone } from '../notify/index.ts';
import { addDevice, pushKey, removeDevice } from '../notify/push.ts';
import { channelOf } from '../notify/whatsapp.ts';
import { accountRoutes } from '../core/account.ts';
import { createAgentWithKey, revokeAgent, setAgentPaused } from '../core/apikeys.ts';
import { approvalView, cancelApproval, effectiveAction, getApproval } from '../approvals/engine.ts';
import { approveInDashboard, editInDashboard, isUnlocked, sendUnlockCode, shownApproval, unlock } from '../approvals/dashboard.ts';
import { describeAction } from '../voice/speech.ts';
import { confirmPhoneChange, io as phoneIo, startPhoneChange } from '../approvals/phone.ts';
import { ApiError } from '../core/errors.ts';
import { LANGUAGES } from '../core/language.ts';
import { speechService } from '../voice/transcribe.ts';
import { validQuietHours, validTimeZone } from '../core/quiet.ts';
import { fileKind, MAX_FILE_BYTES, readFileText } from '../agent/files.ts';
import { deleteFile, listFiles, saveFile } from '../files/store.ts';
import { billingView, checkPayment, invoiceUrl, portalUrl, startCheckout } from '../billing/index.ts';
import { note } from '../core/chat.ts';
import { createTask } from '../agent/tasks.ts';
import { placeCall } from '../voice/calls.ts';
import { APP_CATALOGUE, apps } from '../integrations/apps.ts';
import { activeConnections, forgetConnections } from '../integrations/tools.ts';
import { suggestApps } from '../integrations/choose.ts';
import { connectInBrowser, offerConnect } from '../integrations/connect.ts';
import { enqueue } from '../jobs/queue.ts';
import { doingNow, jobAction, jobDetail, listJobs, stepsOf } from '../goals/list.ts';
import { editRecord, forget, getRecord, recall, spending } from '../memory/index.ts';
import { deleteRecipe, learnedRecipes } from '../recipes/index.ts';
import { loosens, Rules, rulesOf, saveRules } from '../core/rules.ts';

const answer = async (reply: FastifyReply, fn: () => unknown) => {
  try { return (await fn()) ?? { ok: true }; } catch (e) {
    if (e instanceof ApiError) return reply.code(e.status).send({ error: e.message, code: e.code });
    throw e;
  }
};

/** Whose event it is. Looked up here, so whoever sends an event can't forget to say. */
export function ownerOf(e: BusEvent): string | null | undefined {
  const [table, id] = 'taskId' in e ? ['tasks', e.taskId] : 'approvalId' in e ? ['approvals', e.approvalId] : ['calls', e.callId];
  return one<{ user_id: string | null }>(`SELECT user_id FROM ${table} WHERE id = ?`, id)?.user_id;
}

/**
 * Dashboard API. Everyone signs in with their own phone (core/session.ts), and every route below works for
 * `req.userId` only: the user always comes from the session, never from the request.
 */
export async function dashboardRoutes(app: FastifyInstance) {
  app.decorateRequest('userId', '');

  /** Before signing in: how to reach Agent-O-Phone, and the code that goes to the user's phone. */
  app.register(async (open) => {
    open.get('/welcome', async () => ({ number: config.TWILIO_PHONE_NUMBER ?? null, whatsapp: config.MESSAGE_CHANNEL === 'whatsapp' ? config.TWILIO_WHATSAPP_FROM : null, open: canJoin() }));
    open.post<{ Body: { phone?: string; via?: string } }>('/signin', async (req, reply) => answer(reply, () => startSignIn(String(req.body?.phone ?? ''), req.body?.via === 'call' ? 'call' : 'message', async (userId, phone, code, via) => {
      if (via === 'call') return phoneIo.call(phone, code);
      return codeToPhone(userId, `Agent-O-Phone sign-in code: ${code}. It works for 10 minutes. If you didn't ask for this, ignore it and don't share it.`, code);
    })));
    open.post<{ Body: { phone?: string; code?: string } }>('/signin/confirm', async (req, reply) => answer(reply, () => {
      const { token } = confirmSignIn(String(req.body?.phone ?? ''), String(req.body?.code ?? ''));
      void reply.header('set-cookie', sessionCookie(req, token));
    }));
    open.post('/signout', async (req, reply) => { endSession(req); void reply.header('set-cookie', sessionCookie(req, null)); return { ok: true }; });
  }, { prefix: '/api' });

  app.register(async (api) => {
    api.addHook('preHandler', async (req, reply) => {
      const userId = whoIs(req);
      if (!userId || !getUser(userId)) return reply.code(401).send({ error: 'You are signed out. Sign in again.', code: 'signed_out' });
      req.userId = userId;
    });

    api.get('/me', async (req) => {
      const u = getUser(req.userId)!;
      return { ...u, assistant_number: config.TWILIO_PHONE_NUMBER, inbox: u.inbox_id, public_url: config.PUBLIC_BASE_URL ?? null, message_channel: channelOf(u.id), pending_email: pendingEmail(u.id), whatsapp_from: config.TWILIO_WHATSAPP_FROM, languages: Object.entries(LANGUAGES).map(([code, l]) => ({ code, name: l.name, calls: !!l.call })), voice_messages: speechService() };
    });

    api.patch<{ Body: { name?: string; assistant_name?: string; email?: string; phone?: string; safety_preset?: string; sms_only?: boolean; always_call?: boolean; paused_minutes?: number; timezone?: string; language?: string; quiet_hours?: { from: string; to: string } | null } }>('/me', async (req, reply) => {
      const b = req.body ?? {};
      if (b.assistant_name !== undefined) {
        const c = checkAssistantName(String(b.assistant_name));
        if (!c.ok) return reply.code(400).send({ error: c.problem });
        run('UPDATE users SET assistant_name = ? WHERE id = ?', c.name, req.userId);
      }
      if (b.name) run('UPDATE users SET name = ? WHERE id = ?', b.name.slice(0, 80), req.userId);
      if (b.email !== undefined) {
        if (b.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email)) return reply.code(400).send({ error: 'invalid email' });
        try { await changeEmail(req.userId, b.email.trim()); } catch (e) { if (e instanceof ApiError) return reply.code(e.status).send({ error: e.message, code: e.code }); throw e; }
      }
      // Approvals and codes go to this number, so it only changes with codes (approvals/phone.ts).
      if (b.phone !== undefined) return reply.code(403).send({ error: 'Changing your number needs a code from your phone.', code: 'code_required' });
      if (b.language !== undefined) {
        if (b.language !== 'auto' && !Object.hasOwn(LANGUAGES, b.language)) return reply.code(400).send({ error: 'Pick a language from the list.' });
        if (b.language === 'auto') run('UPDATE users SET language_auto = 1 WHERE id = ?', req.userId);
        else run('UPDATE users SET language = ?, language_auto = 0 WHERE id = ?', b.language, req.userId);
      }
      if (b.timezone && validTimeZone(b.timezone)) run('UPDATE users SET timezone = ? WHERE id = ?', b.timezone, req.userId);
      if (b.quiet_hours !== undefined) {
        if (b.quiet_hours && !validQuietHours(b.quiet_hours)) return reply.code(400).send({ error: 'Pick a start and end time.' });
        run('UPDATE users SET quiet_hours_json = ? WHERE id = ?', b.quiet_hours ? JSON.stringify({ from: b.quiet_hours.from, to: b.quiet_hours.to }) : null, req.userId);
      }
      if (b.safety_preset && ['cautious', 'balanced', 'custom'].includes(b.safety_preset)) run('UPDATE users SET safety_preset = ? WHERE id = ?', b.safety_preset, req.userId);
      if (b.sms_only !== undefined) run('UPDATE users SET sms_only = ? WHERE id = ?', b.sms_only ? 1 : 0, req.userId);
      if (b.always_call !== undefined) run('UPDATE users SET always_call = ? WHERE id = ?', b.always_call ? 1 : 0, req.userId);
      if (b.paused_minutes !== undefined) run('UPDATE users SET paused_until = ? WHERE id = ?', b.paused_minutes > 0 ? new Date(Date.now() + b.paused_minutes * 60_000).toISOString() : null, req.userId);
      return getUser(req.userId);
    });

    api.get('/feed', async (req) => ({
      tasks: all("SELECT id, source, prompt, status, result_json, created_at, updated_at FROM tasks WHERE user_id = ? ORDER BY created_at DESC LIMIT 30", req.userId),
      approvals: all<{ id: string }>('SELECT id FROM approvals WHERE user_id = ? ORDER BY created_at DESC LIMIT 30', req.userId).map((r) => { const a = getApproval(r.id)!; return { ...approvalView(a), summary: describeAction(effectiveAction(a)) }; }),
      calls: all('SELECT id, direction, purpose, status, outcome, answered_by, duration_s, created_at FROM calls WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', req.userId),
    }));

    api.get<{ Params: { id: string } }>('/tasks/:id', async (req, reply) => {
      const t = one('SELECT * FROM tasks WHERE id = ? AND user_id = ?', req.params.id, req.userId);
      if (!t) return reply.code(404).send({ error: 'not found' });
      return { task: t, events: all('SELECT kind, message, data_json, created_at FROM task_events WHERE task_id = ? ORDER BY id', req.params.id) };
    });

    api.get<{ Params: { id: string } }>('/calls/:id', async (req, reply) => {
      const c = one('SELECT * FROM calls WHERE id = ? AND user_id = ?', req.params.id, req.userId);
      return c ?? reply.code(404).send({ error: 'not found' });
    });

    api.post<{ Body: { prompt: string } }>('/tasks', async (req, reply) => answer(reply, () => {
      const prompt = String(req.body?.prompt ?? '').slice(0, 4000);
      note(req.userId, 'user', prompt, 'dashboard');
      return { task_id: createTask({ userId: req.userId, prompt, source: 'dashboard' }).id };
    }));

    api.post('/test-call', async (req, reply) => answer(reply, () => placeCall({ userId: req.userId, purpose: 'test' })));
    /** "Call me" from the composer mic: an outbound intake call, so the user can speak a task without dialing. */
    api.post('/call-me', async (req, reply) => answer(reply, () => placeCall({ userId: req.userId, purpose: 'intake' })));

    api.get('/agents', async (req) => all("SELECT a.id, a.name, a.status, a.created_at, json_extract(a.policy_json, '$.paused') = 1 paused, (SELECT MAX(last_used_at) FROM api_keys k WHERE k.agent_id = a.id) last_used_at, (SELECT COUNT(*) FROM approvals p WHERE p.agent_id = a.id AND p.created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days')) approvals_7d, (SELECT prefix FROM api_keys k WHERE k.agent_id = a.id AND k.revoked_at IS NULL LIMIT 1) key_prefix FROM agents a WHERE user_id = ? ORDER BY created_at DESC", req.userId));
    api.post<{ Body: { name: string } }>('/agents', async (req) => createAgentWithKey(req.userId, String(req.body?.name ?? 'My agent').slice(0, 80)));
    api.post<{ Params: { id: string } }>('/agents/:id/revoke', async (req, reply) => {
      if (!revokeAgent(req.userId, req.params.id)) return reply.code(404).send({ error: 'That agent no longer exists.' });
      for (const a of all<{ id: string }>("SELECT id FROM approvals WHERE agent_id = ? AND status = 'pending'", req.params.id)) cancelApproval(a.id, ['dashboard']);
      return { ok: true };
    });
    api.patch<{ Params: { id: string }; Body: { paused?: boolean } }>('/agents/:id', async (req, reply) => (setAgentPaused(req.userId, req.params.id, req.body?.paused === true) ? { ok: true } : reply.code(404).send({ error: 'That agent no longer exists.' })));

    accountRoutes(api, answer as never, (r: never, p: FastifyReply) => { void p.header('set-cookie', sessionCookie(r, null)); });

    /** Connected apps (Composio). The OAuth happens on Composio's Connect Link; we only see connection ids. */
    api.get<{ Querystring: { fresh?: string } }>('/apps', async (req) => {
      if (!apps().configured) return { configured: false, catalogue: APP_CATALOGUE, connected: [] };
      const connected = await activeConnections(req.userId, req.query.fresh === '1').catch(() => []);
      return { configured: true, catalogue: APP_CATALOGUE, connected, suggested: suggestApps(getUser(req.userId)!, connected.map((c) => c.toolkit)) };
    });
    /** Connect an app: sign in here (returns the sign-in URL) or get a one-use link on the phone. */
    api.post<{ Body: { toolkit: string; via?: 'browser' | 'message' } }>('/apps/connect', async (req, reply) => {
      const toolkit = String(req.body?.toolkit ?? '').toLowerCase();
      if (!/^[a-z0-9_]{2,60}$/.test(toolkit)) return reply.code(400).send({ error: 'bad toolkit' });
      forgetConnections(req.userId);
      return answer(reply, async () => {
        if (req.body?.via !== 'message') return connectInBrowser(req.userId, toolkit);
        const sent = await offerConnect(req.userId, toolkit);
        if (!sent) throw new ApiError(503, 'apps_off', 'apps are not configured');
        return { sent: true, channel: sent.channel };
      });
    });
    api.post<{ Params: { id: string } }>('/apps/:id/disconnect', async (req) => {
      await apps().disconnect(req.userId, req.params.id);
      forgetConnections(req.userId);
      return { ok: true };
    });

    /** Approvals with the requesting agent's name, newest first. */
    api.get<{ Querystring: { status?: 'waiting' | 'decided' | 'all' } }>('/approvals', async (req) => {
      const f = req.query.status ?? 'all';
      const where = f === 'waiting' ? "AND a.status IN ('pending','calling')" : f === 'decided' ? "AND a.status NOT IN ('pending','calling')" : '';
      const assistant = getUser(req.userId)!.assistant_name;
      const rows = all<{ id: string; agent_name: string | null }>(`SELECT a.id, g.name agent_name FROM approvals a LEFT JOIN agents g ON g.id = a.agent_id WHERE a.user_id = ? ${where} ORDER BY a.created_at DESC LIMIT 100`, req.userId);
      return Promise.all(rows.map((r) => shownApproval(getApproval(r.id)!, r.agent_name ?? assistant)));
    });
    /** "Call me now" about one waiting approval. */
    api.post<{ Params: { id: string } }>('/approvals/:id/call', async (req, reply) => {
      const a = getApproval(req.params.id);
      if (!a || a.user_id !== req.userId || !['pending', 'calling'].includes(a.status)) return reply.code(409).send({ error: 'not waiting' });
      enqueue('approval.call', { approvalId: a.id, attempt: 1 });
      return { ok: true };
    });
    /** Approving or changing here (approvals/dashboard.ts): approving needs a code from the user's phone first. */
    api.post<{ Body: { phone?: string; via?: string } }>('/me/phone', async (req, reply) => answer(reply, () => startPhoneChange(req.userId, String(req.body?.phone ?? ''), req.body?.via === 'call' ? 'call' : 'message')));
    api.post<{ Body: { code?: string } }>('/me/phone/confirm', async (req, reply) => answer(reply, async () => {
      const r = await confirmPhoneChange(req.userId, String(req.body?.code ?? ''));
      if (r.done) endOtherSessions(req);
      return r;
    }));

    /** The user's own files, to attach to emails and forms. */
    const fileView = (f: ReturnType<typeof listFiles>[number]) => ({ id: f.id, name: f.name, size: f.size, source: f.source, created_at: f.created_at });
    api.get('/files', async (req) => listFiles(req.userId).map(fileView));
    api.post<{ Body: { name?: string; type?: string; data?: string } }>('/files', { bodyLimit: Math.ceil(MAX_FILE_BYTES * 1.4) }, async (req, reply) => answer(reply, async () => {
      const bytes = new Uint8Array(Buffer.from(String(req.body?.data ?? ''), 'base64'));
      const kind = fileKind(String(req.body?.name ?? ''), String(req.body?.type ?? ''));
      if (!kind) throw new ApiError(415, 'bad_type', 'Agent-O-Phone can keep PDF, Word, Excel, PowerPoint, text files and photos.');
      if (!bytes.byteLength || bytes.byteLength > MAX_FILE_BYTES) throw new ApiError(413, 'too_large', 'Files can be up to 5 MB.');
      const text = await readFileText(bytes, kind.name, kind.mime).then((f) => f?.text ?? '', () => '');
      return fileView(saveFile({ userId: req.userId, name: kind.name, mime: kind.mime, bytes, text, source: 'dashboard' }));
    }));
    api.delete<{ Params: { id: string } }>('/files/:id', async (req, reply) => (deleteFile(req.userId, req.params.id) ? { ok: true } : reply.code(404).send({ error: 'That file no longer exists.' })));

    api.post('/approvals/unlock/code', async (req, reply) => answer(reply, () => sendUnlockCode(req.userId)));
    api.post<{ Body: { code?: string } }>('/approvals/unlock', async (req, reply) => answer(reply, () => unlock(req.userId, String(req.body?.code ?? ''))));
    api.post<{ Params: { id: string }; Body: { hash?: string } }>('/approvals/:id/approve', async (req, reply) =>
      answer(reply, async () => approvalView(await approveInDashboard(req.userId, req.params.id, req.body?.hash, req.headers['x-approval-unlock']))));
    api.post<{ Params: { id: string }; Body: { hash?: string; fields?: Record<string, unknown> } }>('/approvals/:id/edit', async (req, reply) =>
      answer(reply, async () => approvalView(await editInDashboard(req.userId, req.params.id, req.body?.hash, req.body?.fields ?? {}))));

    /** Saying no from the dashboard. */
    api.post<{ Params: { id: string } }>('/approvals/:id/cancel', async (req, reply) => {
      const a = getApproval(req.params.id);
      if (!a || a.user_id !== req.userId || !['pending', 'calling'].includes(a.status)) return reply.code(409).send({ error: 'not waiting' });
      return approvalView(cancelApproval(a.id, ['dashboard']));
    });

    /** Recent tasks with their progress steps. */
    api.get('/tasks', async (req) => all<{ id: string; prompt: string; status: string; source: string; result_json: string | null; created_at: string }>(
      'SELECT id, prompt, status, source, result_json, created_at FROM tasks WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', req.userId,
    ).map((t) => ({
      ...t,
      steps: stepsOf(t.id), doing: ['queued', 'running'].includes(t.status) ? doingNow(t.id) : null,
      reply: t.result_json ? (JSON.parse(t.result_json) as { spoken?: string }).spoken ?? null : null,
    })));

    api.get('/stats', async (req) => {
      const today = new Date(); today.setUTCHours(0, 0, 0, 0);
      const since = today.toISOString();
      const decided = all<{ created_at: string; decided_at: string }>("SELECT created_at, decided_at FROM approvals WHERE user_id = ? AND status IN ('approved','edited') AND decided_at >= ?", req.userId, since);
      const avg = decided.length ? decided.reduce((n, a) => n + (Date.parse(a.decided_at) - Date.parse(a.created_at)) / 1000, 0) / decided.length : 0;
      const byDay = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(today.getTime() - (6 - i) * 86_400_000);
        const n = one<{ n: number }>('SELECT COUNT(*) n FROM approvals WHERE user_id = ? AND created_at >= ? AND created_at < ?', req.userId, d.toISOString(), new Date(d.getTime() + 86_400_000).toISOString())!.n;
        return { label: d.toLocaleDateString('en', { weekday: 'short', timeZone: 'UTC' }), value: n };
      });
      return {
        waiting: one<{ n: number }>("SELECT COUNT(*) n FROM approvals WHERE user_id = ? AND status IN ('pending','calling')", req.userId)!.n,
        approvedToday: decided.length,
        callsToday: one<{ n: number }>('SELECT COUNT(*) n FROM calls WHERE user_id = ? AND created_at >= ?', req.userId, since)!.n,
        avgDecisionSecs: Math.round(avg),
        byDay,
      };
    });

    /** The audit trail as readable events, paged by id. */
    api.get<{ Querystring: { cursor?: string; kind?: string } }>('/activity', async (req) => {
      const cursor = Number(req.query.cursor) || Number.MAX_SAFE_INTEGER;
      const rows = all<{ id: number; event: string; actor: string; channel: string | null; created_at: string; action: string | null; agent: string | null }>(
        `SELECT l.id, l.event, l.actor, l.channel, l.created_at, COALESCE(a.edited_action_json, a.action_json) action, g.name agent FROM audit_log l
         LEFT JOIN approvals a ON a.id = l.approval_id LEFT JOIN agents g ON g.id = a.agent_id
         WHERE l.user_id = ? AND l.id < ? ORDER BY l.id DESC LIMIT 200`, req.userId, cursor);
      const items = rows.map((r) => ({ ...describeEvent({ ...r, summary: r.action && describeAction(JSON.parse(r.action) as Action) }), id: String(r.id), at: r.created_at, agent: r.agent ?? undefined }))
        .filter((e) => !req.query.kind || e.kind === req.query.kind).slice(0, 40);
      // Next page starts after the last item shown, or after the last row scanned if a filter thinned the page.
      const next = items.length === 40 ? items[39]!.id : rows.length === 200 ? String(rows[199]!.id) : undefined;
      return { items, next };
    });

    /** Everything Agent-O-Phone does for the user, one-off or on a schedule, as one list (goals/list.ts). New ones are made with POST /tasks. */
    api.get('/jobs', async (req) => listJobs(req.userId));
    api.get<{ Params: { id: string } }>('/jobs/:id', async (req, reply) => answer(reply, () => jobDetail(req.userId, req.params.id)));
    api.post<{ Params: { id: string; action: string }; Body: { text?: string } }>('/jobs/:id/:action', async (req, reply) =>
      answer(reply, () => jobAction(req.userId, req.params.id, req.params.action, String(req.body?.text ?? ''))));

    /** What Agent-O-Phone knows (memory/index.ts), the ways of working it learned, and what it couldn't do yet. */
    api.get('/knows', async (req) => ({
      records: recall(req.userId, { include_done: true, limit: 500 }).map((k) => { const r = getRecord(req.userId, k.id)!; return { ...k, amount_value: r.amount_cents === null ? null : r.amount_cents / 100, currency: r.currency, source: r.source }; }),
      spending: spending(req.userId),
      recipes: learnedRecipes(req.userId).map(({ id, title, use_for, steps }) => ({ id, title, use_for, steps })),
      gaps: all('SELECT missing, COUNT(*) times, MAX(created_at) at FROM gaps WHERE user_id = ? GROUP BY lower(missing) ORDER BY at DESC LIMIT 10', req.userId),
    }));
    api.patch<{ Params: { id: string }; Body: { name?: string; amount?: number | null; date?: string | null; on_shopping_list?: boolean } }>('/knows/:id', async (req, reply) => answer(reply, () => { editRecord(req.userId, req.params.id, req.body ?? {}); }));
    api.delete<{ Params: { id: string } }>('/knows/:id', async (req, reply) => (forget(req.userId, req.params.id) || deleteRecipe(req.userId, req.params.id) ? { ok: true } : reply.code(404).send({ error: 'That no longer exists.' })));

    /** The user's rules. Stricter is always fine; anything that gives Agent-O-Phone more freedom needs a code from their phone. */
    api.get('/rules', async (req) => rulesOf(getUser(req.userId)!));
    api.put<{ Body: unknown }>('/rules', async (req, reply) => answer(reply, () => {
      const now = rulesOf(getUser(req.userId)!);
      const next = Rules.safeParse({ ...now, ...(req.body as object) });
      if (!next.success) throw new ApiError(422, 'invalid', 'Check the amount and the rules: a rule needs at least three letters.');
      if (loosens(now, next.data) && !isUnlocked(req.userId, req.headers['x-approval-unlock'])) throw new ApiError(401, 'unlock_required', 'Enter the code from your phone first.');
      audit({ userId: req.userId, event: 'rules.changed', actor: 'user', channel: 'dashboard', detail: { from: now, to: next.data } });
      return saveRules(req.userId, next.data);
    }));

    /** The plan, what was used and paid, and Paddle's checkout and account pages (billing/index.ts). */
    api.get('/billing', async (req) => billingView(req.userId));
    api.post('/billing/checkout', async (req, reply) => answer(reply, () => startCheckout(req.userId)));
    api.post<{ Body: { transaction_id?: string } }>('/billing/check', async (req, reply) => answer(reply, async () => ({ pro: await checkPayment(req.userId, String(req.body?.transaction_id ?? '')) })));
    api.post('/billing/portal', async (req, reply) => answer(reply, async () => ({ url: await portalUrl(req.userId) })));
    api.post<{ Params: { id: string } }>('/billing/invoices/:id', async (req, reply) => answer(reply, async () => ({ url: await invoiceUrl(req.userId, req.params.id) })));

    api.get('/audit', async (req) => all('SELECT * FROM audit_log WHERE user_id = ? ORDER BY id DESC LIMIT 100', req.userId));

    /** Notifications on this device (notify/push.ts). The key is public: the browser needs it to turn them on. */
    api.get('/push', async () => ({ key: pushKey() }));
    api.post<{ Body: { device?: unknown; again?: boolean } }>('/push', async (req, reply) => answer(reply, async () => ({ on: await addDevice(req.userId, sessionOf(req), req.body?.device, req.body?.again === true) })));
    api.delete<{ Body: { endpoint?: string } }>('/push', async (req) => { removeDevice(req.userId, String(req.body?.endpoint ?? '')); return { ok: true }; });

    /** Server-sent events: live task progress, call status and transcripts. */
    api.get('/events', async (req, reply) => {
      reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'access-control-allow-origin': config.WEB_ORIGIN });
      reply.raw.write(': connected\n\n');
      const { userId } = req;
      const off = bus.on((e) => { if (ownerOf(e) === userId) reply.raw.write(`data: ${JSON.stringify(e)}\n\n`); });
      const ping = setInterval(() => reply.raw.write(': ping\n\n'), 20_000);
      req.raw.on('close', () => { off(); clearInterval(ping); });
      reply.hijack();
    });
  }, { prefix: '/api' });
}

const EVENT_TEXT: Record<string, { kind: string; verb: string }> = {
  'approval.created': { kind: 'approval', verb: 'Asked for approval' },
  'approval.approved': { kind: 'approval', verb: 'You approved' },
  'approval.changed': { kind: 'approval', verb: 'You changed' },
  'approval.edited': { kind: 'approval', verb: 'You approved with edits' },
  'approval.cancelled': { kind: 'approval', verb: 'You declined' },
  'approval.expired': { kind: 'approval', verb: 'Expired, not run' },
  'action.executed': { kind: 'executed', verb: 'Done' },
  'action.failed': { kind: 'failed', verb: 'Failed' },
  'rules.changed': { kind: 'app', verb: 'Your rules were changed' },
  'plan.started': { kind: 'app', verb: 'Pro started' },
  'plan.ended': { kind: 'app', verb: 'Pro ended' },
  'phone.changed': { kind: 'app', verb: 'Your phone number was changed' },
  'action.interrupted': { kind: 'failed', verb: "Interrupted, please check" },
  'account.created': { kind: 'app', verb: 'You joined Agent-O-Phone' },
  'signin.done': { kind: 'app', verb: 'You signed in' },
  'signin.code_wrong': { kind: 'failed', verb: 'Wrong code while signing in' },
  'dashboard.unlocked': { kind: 'app', verb: 'You entered a code from your phone' },
  'dashboard.code_wrong': { kind: 'failed', verb: 'Wrong code in the dashboard' },
  'email.confirmed': { kind: 'app', verb: 'Your email address was confirmed' },
  'phone.code_wrong': { kind: 'failed', verb: 'Wrong code while changing your number' },
};
const VIA: Record<string, string> = { voice: 'by phone call', dashboard: 'in the dashboard', whatsapp: 'by WhatsApp', sms: 'by text message', email: 'by email' };
/** 'voice+sms' is a yes on a call plus the code. */
const viaText = (channel: string) => { const [how, code] = channel.split('+'); return `${VIA[how!] ?? 'by message'}${code ? ', with a code' : ''}`; };
function describeEvent(r: { event: string; channel: string | null; summary: string | null }) {
  const t = EVENT_TEXT[r.event] ?? { kind: r.event.startsWith('call') ? 'call' : r.event.startsWith('key') || r.event.startsWith('app') ? 'app' : 'approval', verb: r.event.replace(/[._]/g, ' ') };
  return { kind: t.kind, title: r.summary ? `${t.verb}: ${r.summary}` : t.verb, detail: r.channel ? viaText(r.channel) : undefined };
}
