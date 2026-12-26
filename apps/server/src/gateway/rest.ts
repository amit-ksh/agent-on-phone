import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CreateApprovalRequest, CreateTaskRequest } from '@pah/core';
import { ApiError, approvalView, createApproval, getApproval } from '../approvals/engine.ts';
import { authenticateKey, PAUSED, type AgentAuth } from '../core/apikeys.ts';
import { appName } from '../integrations/apps.ts';
import { activeConnections } from '../integrations/tools.ts';
import { findTools, useApp } from '../integrations/use.ts';
import { createTask, getTask, setTaskStatus } from '../agent/tasks.ts';
import { all } from '../db/index.ts';
import { jwks } from '../core/receipts.ts';

declare module 'fastify' { interface FastifyRequest { agent?: AgentAuth } }

export function sendError(reply: FastifyReply, e: unknown) {
  if (e instanceof ApiError) return reply.code(e.status).send({ error: { code: e.code, message: e.message } });
  if (e instanceof z.ZodError) return reply.code(400).send({ error: { code: 'invalid_request', message: 'invalid request', issues: e.issues } });
  throw e;
}

/** REST API for external agents (docs/04_API_Specification.md). */
const UseAppBody = z.strictObject({
  tool: z.string().max(120),
  toolkit: z.string().max(60).optional(),
  arguments: z.record(z.string(), z.unknown()).default({}),
  summary: z.string().min(1).max(500),
  expires_in: z.number().int().min(60).max(7 * 24 * 3600).optional(),
});

export async function restRoutes(app: FastifyInstance) {
  app.get('/.well-known/jwks.json', async () => jwks());

  app.register(async (v1) => {
    v1.addHook('preHandler', async (req: FastifyRequest, reply) => {
      const agent = authenticateKey(req.headers.authorization);
      if (!agent) return reply.code(401).send({ error: { code: 'unauthorized', message: 'bad or missing API key' } });
      if (agent.policy.paused) return reply.code(403).send({ error: { code: 'paused', message: PAUSED } });
      req.agent = agent;
    });

    v1.post('/approvals', async (req, reply) => {
      try {
        const body = CreateApprovalRequest.parse(req.body);
        const a = await createApproval({ ...body, userId: req.agent!.userId, agentId: req.agent!.agentId, policy: req.agent!.policy });
        return reply.code(202).send({ approval_id: a.id, status: a.status, action_hash: a.action_hash, tier: a.tier, expires_at: a.expires_at });
      } catch (e) { return sendError(reply, e); }
    });

    v1.get<{ Params: { id: string } }>('/approvals/:id', async (req, reply) => {
      const a = getApproval(req.params.id);
      if (!a || a.user_id !== req.agent!.userId) return reply.code(404).send({ error: { code: 'not_found', message: 'approval not found' } });
      return approvalView(a);
    });

    v1.post('/tasks', async (req, reply) => {
      try {
        const body = CreateTaskRequest.parse(req.body);
        const t = createTask({ userId: req.agent!.userId, prompt: body.prompt, deliver: body.deliver, source: 'api', agentId: req.agent!.agentId });
        return reply.code(202).send({ task_id: t.id, status: t.status });
      } catch (e) { return sendError(reply, e); }
    });

    v1.get<{ Params: { id: string } }>('/tasks/:id', async (req, reply) => {
      const t = getTask(req.params.id);
      if (!t || t.user_id !== req.agent!.userId) return reply.code(404).send({ error: { code: 'not_found', message: 'task not found' } });
      const events = all('SELECT kind, message, created_at FROM task_events WHERE task_id = ? ORDER BY id', t.id);
      return { task_id: t.id, status: t.status, prompt: t.prompt, result: t.result_json ? JSON.parse(t.result_json) : null, events };
    });

    /** Connected apps: which apps the user has connected, which tools they offer, and a single "use" entry point. */
    v1.get('/apps', async (req, reply) => {
      try { return { apps: (await activeConnections(req.agent!.userId)).map((c) => ({ toolkit: c.toolkit, name: appName(c.toolkit) })) }; } catch (e) { return sendError(reply, e); }
    });

    v1.get<{ Querystring: { toolkit?: string; q?: string } }>('/apps/tools', async (req, reply) => {
      try {
        const connected = (await activeConnections(req.agent!.userId)).map((c) => c.toolkit);
        const kits = req.query.toolkit ? connected.filter((k) => k === req.query.toolkit) : connected;
        return { tools: await findTools(kits, req.query.q) };
      } catch (e) { return sendError(reply, e); }
    });

    v1.post('/apps/use', async (req, reply) => {
      try {
        const b = UseAppBody.parse(req.body);
        const r = await useApp({ ...b, userId: req.agent!.userId, agentId: req.agent!.agentId, policy: req.agent!.policy });
        return reply.code(r.status === 'done' ? 200 : 202).send(r);
      } catch (e) { return sendError(reply, e); }
    });

    v1.post<{ Params: { id: string } }>('/tasks/:id/cancel', async (req, reply) => {
      const t = getTask(req.params.id);
      if (!t || t.user_id !== req.agent!.userId) return reply.code(404).send({ error: { code: 'not_found', message: 'task not found' } });
      setTaskStatus(t.id, 'cancelled');
      return { task_id: t.id, status: 'cancelled' };
    });
  }, { prefix: '/v1' });
}
