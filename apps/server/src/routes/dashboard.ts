import type { FastifyInstance, FastifyReply } from 'fastify';
import { checkAssistantName } from '@pah/core';
import { timingSafeEqual } from 'node:crypto';
import { config } from '../config.ts';
import { all, one, run } from '../db/index.ts';
import { bus } from '../events.ts';
import { OWNER_ID, getUser } from '../core/users.ts';
import { createAgentWithKey, revokeAgent } from '../core/apikeys.ts';
import { approvalView, cancelApproval, getApproval } from '../approvals/engine.ts';
import { approveInDashboard, editInDashboard, sendUnlockCode, unlock } from '../approvals/dashboard.ts';
import { confirmPhoneChange, startPhoneChange } from '../approvals/phone.ts';
import { ApiError } from '../core/errors.ts';
import { LANGUAGES } from '../core/language.ts';
import { speechService } from '../voice/transcribe.ts';
import { validQuietHours, validTimeZone } from '../core/quiet.ts';
import { fileKind, MAX_FILE_BYTES, readFileText } from '../agent/files.ts';
import { deleteFile, listFiles, saveFile } from '../files/store.ts';
import { createTask } from '../agent/tasks.ts';
import { placeCall } from '../voice/calls.ts';
import { APP_CATALOGUE, apps } from '../integrations/apps.ts';
import { activeConnections, forgetConnections } from '../integrations/tools.ts';
import { connectInBrowser, offerConnect } from '../integrations/connect.ts';
import { enqueue } from '../jobs/queue.ts';
import { answersOf, createGoal, memoryOf, planGoal, planOf, runGoalNow, setGoalStatus, type GoalRow } from '../goals/index.ts';

/**
 * Dashboard API (single-user owner mode). Protected by DASHBOARD_TOKEN when set; required in production.
 * Real sign-in (Google / email code) is planned in docs/07.
 */
export async function dashboardRoutes(app: FastifyInstance) {
  app.register(async (api) => {
    api.addHook('preHandler', async (req, reply) => {
      if (!config.DASHBOARD_TOKEN) return;
      const got = String(req.headers['x-dashboard-token'] ?? (req.query as Record<string, string>).token ?? '');
      const a = Buffer.from(got), b = Buffer.from(config.DASHBOARD_TOKEN);
      if (a.length !== b.length || !timingSafeEqual(a, b)) return reply.code(401).send({ error: 'unauthorized' });
    });

    api.get('/me', async () => {
      const u = getUser(OWNER_ID)!;
      return { ...u, assistant_number: config.TWILIO_PHONE_NUMBER, inbox: u.inbox_id, public_url: config.PUBLIC_BASE_URL ?? null, message_channel: config.MESSAGE_CHANNEL, whatsapp_from: config.TWILIO_WHATSAPP_FROM, languages: Object.entries(LANGUAGES).map(([code, l]) => ({ code, name: l.name, calls: !!l.call })), voice_messages: speechService() };
    });

    api.patch<{ Body: { name?: string; assistant_name?: string; email?: string; phone?: string; safety_preset?: string; sms_only?: boolean; always_call?: boolean; paused_minutes?: number; timezone?: string; language?: string; quiet_hours?: { from: string; to: string } | null } }>('/me', async (req, reply) => {
      const b = req.body ?? {};
      if (b.assistant_name !== undefined) {
        const c = checkAssistantName(String(b.assistant_name));
        if (!c.ok) return reply.code(400).send({ error: c.problem });
        run('UPDATE users SET assistant_name = ? WHERE id = ?', c.name, OWNER_ID);
      }
      if (b.name) run('UPDATE users SET name = ? WHERE id = ?', b.name.slice(0, 80), OWNER_ID);
      if (b.email !== undefined) {
        if (b.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email)) return reply.code(400).send({ error: 'invalid email' });
        run('UPDATE users SET email = ? WHERE id = ?', b.email || null, OWNER_ID);
      }
      // Approvals and codes go to this number, so it only changes with codes (approvals/phone.ts).
      if (b.phone !== undefined) return reply.code(403).send({ error: 'Changing your number needs a code from your phone.', code: 'code_required' });
      if (b.language !== undefined) {
        if (b.language !== 'auto' && !Object.hasOwn(LANGUAGES, b.language)) return reply.code(400).send({ error: 'Pick a language from the list.' });
        if (b.language === 'auto') run('UPDATE users SET language_auto = 1 WHERE id = ?', OWNER_ID);
        else run('UPDATE users SET language = ?, language_auto = 0 WHERE id = ?', b.language, OWNER_ID);
      }
      if (b.timezone && validTimeZone(b.timezone)) run('UPDATE users SET timezone = ? WHERE id = ?', b.timezone, OWNER_ID);
      if (b.quiet_hours !== undefined) {
        if (b.quiet_hours && !validQuietHours(b.quiet_hours)) return reply.code(400).send({ error: 'Pick a start and end time.' });
        run('UPDATE users SET quiet_hours_json = ? WHERE id = ?', b.quiet_hours ? JSON.stringify({ from: b.quiet_hours.from, to: b.quiet_hours.to }) : null, OWNER_ID);
      }
      if (b.safety_preset && ['cautious', 'balanced', 'custom'].includes(b.safety_preset)) run('UPDATE users SET safety_preset = ? WHERE id = ?', b.safety_preset, OWNER_ID);
      if (b.sms_only !== undefined) run('UPDATE users SET sms_only = ? WHERE id = ?', b.sms_only ? 1 : 0, OWNER_ID);
      if (b.always_call !== undefined) run('UPDATE users SET always_call = ? WHERE id = ?', b.always_call ? 1 : 0, OWNER_ID);
      if (b.paused_minutes !== undefined) run('UPDATE users SET paused_until = ? WHERE id = ?', b.paused_minutes > 0 ? new Date(Date.now() + b.paused_minutes * 60_000).toISOString() : null, OWNER_ID);
      return getUser(OWNER_ID);
    });

    api.get('/feed', async () => ({
      tasks: all("SELECT id, source, prompt, status, result_json, created_at, updated_at FROM tasks WHERE user_id = ? ORDER BY created_at DESC LIMIT 30", OWNER_ID),
      approvals: all<{ id: string }>('SELECT id FROM approvals WHERE user_id = ? ORDER BY created_at DESC LIMIT 30', OWNER_ID).map((r) => approvalView(getApproval(r.id)!)),
      calls: all('SELECT id, direction, purpose, status, outcome, answered_by, duration_s, created_at FROM calls WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', OWNER_ID),
    }));

    api.get<{ Params: { id: string } }>('/tasks/:id', async (req, reply) => {
      const t = one('SELECT * FROM tasks WHERE id = ? AND user_id = ?', req.params.id, OWNER_ID);
      if (!t) return reply.code(404).send({ error: 'not found' });
      return { task: t, events: all('SELECT kind, message, data_json, created_at FROM task_events WHERE task_id = ? ORDER BY id', req.params.id) };
    });

    api.get<{ Params: { id: string } }>('/calls/:id', async (req, reply) => {
      const c = one('SELECT * FROM calls WHERE id = ? AND user_id = ?', req.params.id, OWNER_ID);
      return c ?? reply.code(404).send({ error: 'not found' });
    });

    api.post<{ Body: { prompt: string } }>('/tasks', async (req) => {
      const t = createTask({ userId: OWNER_ID, prompt: String(req.body?.prompt ?? '').slice(0, 4000), source: 'dashboard' });
      return { task_id: t.id };
    });

    api.post('/test-call', async () => placeCall({ userId: OWNER_ID, purpose: 'test' }));
    /** "Call me" from the composer mic: an outbound intake call, so the user can speak a task without dialing. */
    api.post('/call-me', async () => placeCall({ userId: OWNER_ID, purpose: 'intake' }));

    api.get('/agents', async () => all("SELECT a.id, a.name, a.status, a.first_request_at, a.created_at, (SELECT prefix FROM api_keys k WHERE k.agent_id = a.id AND k.revoked_at IS NULL LIMIT 1) key_prefix FROM agents a WHERE user_id = ? ORDER BY created_at DESC", OWNER_ID));
    api.post<{ Body: { name: string } }>('/agents', async (req) => createAgentWithKey(OWNER_ID, String(req.body?.name ?? 'My agent').slice(0, 80)));
    api.post<{ Params: { id: string } }>('/agents/:id/revoke', async (req) => { revokeAgent(req.params.id); return { ok: true }; });

    /** Connected apps (Composio). The OAuth happens on Composio's Connect Link; we only see connection ids. */
    api.get<{ Querystring: { fresh?: string } }>('/apps', async (req) => {
      if (!apps().configured) return { configured: false, catalogue: APP_CATALOGUE, connected: [] };
      const connected = await activeConnections(OWNER_ID, req.query.fresh === '1').catch(() => []);
      return { configured: true, catalogue: APP_CATALOGUE, connected };
    });
    /** Connect an app: sign in here (returns the sign-in URL) or get a one-use link on the phone. */
    api.post<{ Body: { toolkit: string; via?: 'browser' | 'message' } }>('/apps/connect', async (req, reply) => {
      const toolkit = String(req.body?.toolkit ?? '').toLowerCase();
      if (!/^[a-z0-9_]{2,60}$/.test(toolkit)) return reply.code(400).send({ error: 'bad toolkit' });
      forgetConnections(OWNER_ID);
      if (req.body?.via === 'message') {
        const sent = await offerConnect(OWNER_ID, toolkit);
        return sent ? { sent: true, channel: sent.channel } : reply.code(503).send({ error: 'apps are not configured' });
      }
      return connectInBrowser(OWNER_ID, toolkit);
    });
    api.post<{ Params: { id: string } }>('/apps/:id/disconnect', async (req) => {
      await apps().disconnect(OWNER_ID, req.params.id);
      forgetConnections(OWNER_ID);
      return { ok: true };
    });

    /** Approvals with the requesting agent's name, newest first. */
    api.get<{ Querystring: { status?: 'waiting' | 'decided' | 'all' } }>('/approvals', async (req) => {
      const f = req.query.status ?? 'all';
      const where = f === 'waiting' ? "AND a.status IN ('pending','calling')" : f === 'decided' ? "AND a.status NOT IN ('pending','calling')" : '';
      const assistant = getUser(OWNER_ID)!.assistant_name;
      return all<{ id: string; agent_name: string | null }>(`SELECT a.id, g.name agent_name FROM approvals a LEFT JOIN agents g ON g.id = a.agent_id WHERE a.user_id = ? ${where} ORDER BY a.created_at DESC LIMIT 100`, OWNER_ID)
        .map((r) => ({ ...approvalView(getApproval(r.id)!), agent: r.agent_name ?? assistant }));
    });
    /** "Call me now" about one waiting approval. */
    api.post<{ Params: { id: string } }>('/approvals/:id/call', async (req, reply) => {
      const a = getApproval(req.params.id);
      if (!a || a.user_id !== OWNER_ID || !['pending', 'calling'].includes(a.status)) return reply.code(409).send({ error: 'not waiting' });
      enqueue('approval.call', { approvalId: a.id, attempt: 1 });
      return { ok: true };
    });
    /** Approving or changing here (approvals/dashboard.ts): approving needs a code from the user's phone first. */
    const answer = async (reply: FastifyReply, fn: () => unknown) => {
      try { return (await fn()) ?? { ok: true }; } catch (e) {
        if (e instanceof ApiError) return reply.code(e.status).send({ error: e.message, code: e.code });
        throw e;
      }
    };
    api.post<{ Body: { phone?: string; via?: string } }>('/me/phone', async (req, reply) => answer(reply, () => startPhoneChange(OWNER_ID, String(req.body?.phone ?? ''), req.body?.via === 'call' ? 'call' : 'message')));
    api.post<{ Body: { code?: string } }>('/me/phone/confirm', async (req, reply) => answer(reply, () => confirmPhoneChange(OWNER_ID, String(req.body?.code ?? ''))));

    /** The user's own files, to attach to emails and forms. */
    const fileView = (f: ReturnType<typeof listFiles>[number]) => ({ id: f.id, name: f.name, size: f.size, source: f.source, created_at: f.created_at });
    api.get('/files', async () => listFiles(OWNER_ID).map(fileView));
    api.post<{ Body: { name?: string; type?: string; data?: string } }>('/files', { bodyLimit: Math.ceil(MAX_FILE_BYTES * 1.4) }, async (req, reply) => answer(reply, async () => {
      const bytes = new Uint8Array(Buffer.from(String(req.body?.data ?? ''), 'base64'));
      const kind = fileKind(String(req.body?.name ?? ''), String(req.body?.type ?? ''));
      if (!kind) throw new ApiError(415, 'bad_type', 'kerr can keep PDF, Word, Excel, PowerPoint, text files and photos.');
      if (!bytes.byteLength || bytes.byteLength > MAX_FILE_BYTES) throw new ApiError(413, 'too_large', 'Files can be up to 5 MB.');
      const text = await readFileText(bytes, kind.name, kind.mime).then((f) => f?.text ?? '', () => '');
      return fileView(saveFile({ userId: OWNER_ID, name: kind.name, mime: kind.mime, bytes, text, source: 'dashboard' }));
    }));
    api.delete<{ Params: { id: string } }>('/files/:id', async (req, reply) => (deleteFile(OWNER_ID, req.params.id) ? { ok: true } : reply.code(404).send({ error: 'That file no longer exists.' })));

    api.post('/approvals/unlock/code', async (_req, reply) => answer(reply, () => sendUnlockCode(OWNER_ID)));
    api.post<{ Body: { code?: string } }>('/approvals/unlock', async (req, reply) => answer(reply, () => unlock(OWNER_ID, String(req.body?.code ?? ''))));
    api.post<{ Params: { id: string }; Body: { hash?: string } }>('/approvals/:id/approve', async (req, reply) =>
      answer(reply, async () => approvalView(await approveInDashboard(OWNER_ID, req.params.id, req.body?.hash, req.headers['x-approval-unlock']))));
    api.post<{ Params: { id: string }; Body: { hash?: string; fields?: Record<string, unknown> } }>('/approvals/:id/edit', async (req, reply) =>
      answer(reply, async () => approvalView(await editInDashboard(OWNER_ID, req.params.id, req.body?.hash, req.body?.fields ?? {}))));

    /** Saying no from the dashboard. */
    api.post<{ Params: { id: string } }>('/approvals/:id/cancel', async (req, reply) => {
      const a = getApproval(req.params.id);
      if (!a || a.user_id !== OWNER_ID || !['pending', 'calling'].includes(a.status)) return reply.code(409).send({ error: 'not waiting' });
      return approvalView(cancelApproval(a.id, ['dashboard']));
    });

    /** Recent tasks with their progress steps. */
    api.get('/tasks', async () => all<{ id: string; prompt: string; status: string; source: string; result_json: string | null; created_at: string }>(
      'SELECT id, prompt, status, source, result_json, created_at FROM tasks WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', OWNER_ID,
    ).map((t) => ({
      ...t,
      steps: all<{ message: string }>("SELECT message FROM task_events WHERE task_id = ? AND kind IN ('tool','note') ORDER BY id", t.id).map((e) => e.message),
      reply: t.result_json ? (JSON.parse(t.result_json) as { spoken?: string }).spoken ?? null : null,
    })));

    api.get('/stats', async () => {
      const today = new Date(); today.setUTCHours(0, 0, 0, 0);
      const since = today.toISOString();
      const decided = all<{ created_at: string; decided_at: string }>("SELECT created_at, decided_at FROM approvals WHERE user_id = ? AND status IN ('approved','edited') AND decided_at >= ?", OWNER_ID, since);
      const avg = decided.length ? decided.reduce((n, a) => n + (Date.parse(a.decided_at) - Date.parse(a.created_at)) / 1000, 0) / decided.length : 0;
      const byDay = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(today.getTime() - (6 - i) * 86_400_000);
        const n = one<{ n: number }>('SELECT COUNT(*) n FROM approvals WHERE user_id = ? AND created_at >= ? AND created_at < ?', OWNER_ID, d.toISOString(), new Date(d.getTime() + 86_400_000).toISOString())!.n;
        return { label: d.toLocaleDateString('en', { weekday: 'short', timeZone: 'UTC' }), value: n };
      });
      return {
        waiting: one<{ n: number }>("SELECT COUNT(*) n FROM approvals WHERE user_id = ? AND status IN ('pending','calling')", OWNER_ID)!.n,
        approvedToday: decided.length,
        callsToday: one<{ n: number }>('SELECT COUNT(*) n FROM calls WHERE user_id = ? AND created_at >= ?', OWNER_ID, since)!.n,
        avgDecisionSecs: Math.round(avg),
        byDay,
      };
    });

    /** The audit trail as readable events, paged by id. */
    api.get<{ Querystring: { cursor?: string; kind?: string } }>('/activity', async (req) => {
      const cursor = Number(req.query.cursor) || Number.MAX_SAFE_INTEGER;
      const rows = all<{ id: number; event: string; actor: string; channel: string | null; created_at: string; summary: string | null; agent: string | null }>(
        `SELECT l.id, l.event, l.actor, l.channel, l.created_at, a.summary, g.name agent FROM audit_log l
         LEFT JOIN approvals a ON a.id = l.approval_id LEFT JOIN agents g ON g.id = a.agent_id
         WHERE l.user_id = ? AND l.id < ? ORDER BY l.id DESC LIMIT 200`, OWNER_ID, cursor);
      const items = rows.map((r) => ({ ...describeEvent(r), id: String(r.id), at: r.created_at, agent: r.agent ?? undefined }))
        .filter((e) => !req.query.kind || e.kind === req.query.kind).slice(0, 40);
      // Next page starts after the last item shown, or after the last row scanned if a filter thinned the page.
      const next = items.length === 40 ? items[39]!.id : rows.length === 200 ? String(rows[199]!.id) : undefined;
      return { items, next };
    });

    /** Long-running goals: what kerr is working on until told to stop. */
    api.get('/goals', async () => all<GoalRow>('SELECT * FROM goals WHERE user_id = ? ORDER BY created_at DESC', OWNER_ID).map((g) => {
      const plan = planOf(g);
      const answers = answersOf(g);
      const waiting = one<{ n: number }>(`SELECT COUNT(*) n FROM approvals a JOIN goal_links l ON l.kind = 'approval' AND l.ref_id = a.id WHERE l.goal_id = ? AND a.status IN ('pending','calling')`, g.id)!.n;
      return {
        id: g.id, title: g.title, request: g.request, status: g.status, cadence: plan.cadence, runs: g.runs,
        next_run_at: g.next_run_at, last_run_at: g.last_run_at, created_at: g.created_at, apps: plan.apps, each_run: plan.each_run,
        needs: plan.needs.map((n) => ({ question: n.question, answered: !!answers[n.key] })), notes: memoryOf(g).slice(-12).reverse(), waiting,
        watching: plan.watch.map((w) => w.url ?? w.search!),
      };
    }));
    /** One goal with its answers, runs and everything it asked for. */
    api.get<{ Params: { id: string } }>('/goals/:id', async (req, reply) => {
      const g = one<GoalRow>('SELECT * FROM goals WHERE id = ? AND user_id = ?', req.params.id, OWNER_ID);
      if (!g) return reply.code(404).send({ error: 'That goal no longer exists.' });
      const plan = planOf(g), answers = answersOf(g);
      const linked = (kind: 'run' | 'approval', limit: number) => all<{ ref_id: string }>('SELECT ref_id FROM goal_links WHERE goal_id = ? AND kind = ? ORDER BY created_at DESC, rowid DESC LIMIT ?', g.id, kind, limit).map((l) => l.ref_id);
      const assistant = getUser(OWNER_ID)!.assistant_name;
      return {
        stop_when: plan.stop_when ?? null, notes: memoryOf(g).slice(-50).reverse(),
        answers: plan.needs.map((n) => ({ question: n.question, answer: answers[n.key]?.replace(/^\[([^\]\n]+)\]\n[\s\S]*$/, 'File: $1').slice(0, 400) })),
        approvals: linked('approval', 30).map((id) => getApproval(id)).filter((a) => !!a).map((a) => ({ ...approvalView(a), agent: assistant })),
        runs: linked('run', 20).map((id) => one<{ id: string; status: string; created_at: string; result_json: string | null }>('SELECT id, status, created_at, result_json FROM tasks WHERE id = ?', id)).filter((t) => !!t)
          .map(({ result_json, ...t }) => ({ ...t, result: result_json ? (JSON.parse(result_json) as { spoken?: string }).spoken ?? null : null })),
      };
    });
    api.post<{ Body: { request: string } }>('/goals', async (req, reply) => {
      const request = String(req.body?.request ?? '').trim().slice(0, 4000);
      if (request.length < 8) return reply.code(400).send({ error: 'Describe the goal in a sentence or two' });
      const plan = await planGoal(request);
      if (!plan) return reply.code(422).send({ error: "I couldn't turn that into an ongoing goal. Try describing what should keep happening." });
      const g = await createGoal(OWNER_ID, request, plan);
      return { id: g.id, status: g.status };
    });
    api.post<{ Params: { id: string; action: string } }>('/goals/:id/:action', async (req, reply) => {
      const g = one<GoalRow>('SELECT * FROM goals WHERE id = ? AND user_id = ?', req.params.id, OWNER_ID);
      if (!g) return reply.code(404).send({ error: 'not found' });
      const a = req.params.action;
      if (a === 'run') { if (g.status !== 'running') return reply.code(409).send({ error: 'Only a running goal can run now' }); runGoalNow(g.id); }
      else if (a === 'pause' || a === 'resume' || a === 'stop') setGoalStatus(g.id, a === 'pause' ? 'paused' : a === 'stop' ? 'stopped' : 'running');
      else return reply.code(400).send({ error: 'unknown action' });
      return { ok: true };
    });

    api.get('/audit', async () => all('SELECT * FROM audit_log WHERE user_id = ? ORDER BY id DESC LIMIT 100', OWNER_ID));

    /** Server-sent events: live task progress, call status and transcripts. */
    api.get('/events', async (req, reply) => {
      reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'access-control-allow-origin': config.WEB_ORIGIN });
      reply.raw.write(': connected\n\n');
      const off = bus.on((e) => reply.raw.write(`data: ${JSON.stringify(e)}\n\n`));
      const ping = setInterval(() => reply.raw.write(': ping\n\n'), 20_000);
      req.raw.on('close', () => { off(); clearInterval(ping); });
      reply.hijack();
    });
  }, { prefix: '/api' });
}

const EVENT_TEXT: Record<string, { kind: string; verb: string }> = {
  'approval.created': { kind: 'approval', verb: 'Asked for approval' },
  'approval.approved': { kind: 'approval', verb: 'You approved' },
  'approval.edited': { kind: 'approval', verb: 'You approved with edits' },
  'approval.cancelled': { kind: 'approval', verb: 'You declined' },
  'approval.expired': { kind: 'approval', verb: 'Expired, not run' },
  'action.executed': { kind: 'executed', verb: 'Done' },
  'action.failed': { kind: 'failed', verb: 'Failed' },
  'phone.changed': { kind: 'app', verb: 'Your phone number was changed' },
  'phone.code_wrong': { kind: 'failed', verb: 'Wrong code while changing your number' },
};
function describeEvent(r: { event: string; channel: string | null; summary: string | null }) {
  const t = EVENT_TEXT[r.event] ?? { kind: r.event.startsWith('call') ? 'call' : r.event.startsWith('key') || r.event.startsWith('app') ? 'app' : 'approval', verb: r.event.replace(/[._]/g, ' ') };
  return { kind: t.kind, title: r.summary ? `${t.verb}: ${r.summary}` : t.verb, detail: r.channel ? `via ${r.channel}` : undefined };
}
