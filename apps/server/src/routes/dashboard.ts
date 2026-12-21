import type { FastifyInstance } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { config } from '../config.ts';
import { all, one, run } from '../db/index.ts';
import { bus } from '../events.ts';
import { OWNER_ID, getUser } from '../core/users.ts';
import { createAgentWithKey, revokeAgent } from '../core/apikeys.ts';
import { approvalView, getApproval } from '../approvals/engine.ts';
import { createTask } from '../agent/tasks.ts';
import { placeCall } from '../voice/calls.ts';
import { APP_CATALOGUE, apps } from '../integrations/apps.ts';
import { activeConnections, forgetConnections } from '../integrations/tools.ts';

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
      return { ...u, assistant_number: config.TWILIO_PHONE_NUMBER, inbox: u.inbox_id, public_url: config.PUBLIC_BASE_URL ?? null };
    });

    api.patch<{ Body: { name?: string; safety_preset?: string; sms_only?: boolean; paused_minutes?: number } }>('/me', async (req) => {
      const b = req.body ?? {};
      if (b.name) run('UPDATE users SET name = ? WHERE id = ?', b.name, OWNER_ID);
      if (b.safety_preset && ['cautious', 'balanced', 'custom'].includes(b.safety_preset)) run('UPDATE users SET safety_preset = ? WHERE id = ?', b.safety_preset, OWNER_ID);
      if (b.sms_only !== undefined) run('UPDATE users SET sms_only = ? WHERE id = ?', b.sms_only ? 1 : 0, OWNER_ID);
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
    api.post<{ Body: { toolkit: string } }>('/apps/connect', async (req, reply) => {
      const toolkit = String(req.body?.toolkit ?? '').toLowerCase();
      if (!/^[a-z0-9_]{2,60}$/.test(toolkit)) return reply.code(400).send({ error: 'bad toolkit' });
      forgetConnections(OWNER_ID);
      return apps().connect(OWNER_ID, toolkit);
    });
    api.post<{ Params: { id: string } }>('/apps/:id/disconnect', async (req) => {
      await apps().disconnect(OWNER_ID, req.params.id);
      forgetConnections(OWNER_ID);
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
