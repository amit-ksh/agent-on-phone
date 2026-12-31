import type { FastifyInstance } from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { Action, CreateApprovalRequest } from '@pah/core';
import { ApiError, approvalView, createApproval, getApproval } from '../approvals/engine.ts';
import { authenticateKey, PAUSED, type AgentAuth } from '../core/apikeys.ts';
import { createTask, getTask } from '../agent/tasks.ts';
import { appName } from '../integrations/apps.ts';
import { activeConnections } from '../integrations/tools.ts';
import { useApp, findTools } from '../integrations/use.ts';

const INSTRUCTIONS = `Agent-O-Phone lets you ask the user for approval by phone, and act in the apps they connected.
For the user's apps (Gmail, Calendar, GitHub, Slack, Notion, ...): list_apps, then find_app_tools, then use_app. Read-only tools return data at once; anything else phones the user first and returns an approval_id to poll.
Before sending any email, making any payment, deleting data, or changing an account, call request_approval with a plain-language summary and the exact action.
Do not proceed until get_approval returns "approved" or "edited" (use the edited payload if present). If it is "cancelled" or "expired", stop and tell the user.
Poll get_approval every 10-20 seconds; the user is being phoned and usually answers within a minute or two.`;

const text = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, ...text({ error: e instanceof ApiError ? { code: e.code, message: e.message } : String((e as Error).message ?? e) }) });

function buildServer(agent: AgentAuth) {
  const server = new McpServer({ name: 'Agent-O-Phone', version: '0.1.0' }, { instructions: INSTRUCTIONS });

  server.registerTool('request_approval', {
    title: 'Ask the human by phone',
    description: 'Ask the user to approve an exact action before you do it (by message, or a call when it matters). Returns immediately with approval_id and status "pending". Supported action types: send_email (sent from the user\'s own Gmail or Outlook after approval, so write it as the user and sign with their name, never as an assistant), tool_call (prefer use_app), payment, delete_data, account_change, booking, post_message, custom.',
    inputSchema: {
      summary: z.string().describe('One plain sentence the user will hear, e.g. "Email Acme support to cancel the trial."'),
      action: z.object({ type: z.string(), payload: z.record(z.string(), z.unknown()) }).describe('The exact action. send_email payload: {to: string[], subject, body}. payment payload: {amount_cents, currency, payee, reference?}.'),
      context_urls: z.array(z.string()).optional(),
      expires_in: z.number().int().optional().describe('Seconds until the request expires (default 3600).'),
    },
  }, async (args) => {
    try {
      const req = CreateApprovalRequest.parse({ summary: args.summary, action: Action.parse(args.action), context_urls: args.context_urls, expires_in: args.expires_in ?? 3600 });
      const a = await createApproval({ ...req, userId: agent.userId, agentId: agent.agentId, policy: agent.policy });
      return text({ approval_id: a.id, status: a.status, tier: a.tier, action_hash: a.action_hash, expires_at: a.expires_at, next: 'Call get_approval to check the result.' });
    } catch (e) { return fail(e); }
  });

  server.registerTool('list_apps', {
    title: 'List connected apps',
    description: 'Apps the user has connected (for use_app).',
    inputSchema: {},
  }, async () => {
    try { return text((await activeConnections(agent.userId)).map((c) => ({ toolkit: c.toolkit, name: appName(c.toolkit) }))); } catch (e) { return fail(e); }
  });

  server.registerTool('find_app_tools', {
    title: 'Find app tools',
    description: 'Search the tools of the user\'s connected apps. Returns tool names, required arguments and descriptions.',
    inputSchema: { query: z.string().describe('What you want to do, e.g. "create calendar event"'), toolkit: z.string().optional().describe('Limit to one app, e.g. googlecalendar') },
  }, async ({ query, toolkit }) => {
    try {
      const connected = (await activeConnections(agent.userId)).map((c) => c.toolkit);
      return text(await findTools(toolkit ? connected.filter((k) => k === toolkit) : connected, query));
    } catch (e) { return fail(e); }
  });

  server.registerTool('use_app', {
    title: 'Use a connected app',
    description: 'Run a tool in one of the user\'s apps. Read-only tools return {status:"done", result}. Tools that send, create, change or delete return {status:"pending_approval", approval_id}: the user is asked, and the tool runs only after they approve. Poll get_approval for the result.',
    inputSchema: {
      tool: z.string().describe('Exact tool name from find_app_tools, e.g. GITHUB_CREATE_AN_ISSUE'),
      arguments: z.record(z.string(), z.unknown()),
      summary: z.string().describe('One plain sentence the user will hear.'),
    },
  }, async (args) => {
    try { return text(await useApp({ userId: agent.userId, agentId: agent.agentId, policy: agent.policy, tool: args.tool, arguments: args.arguments, summary: args.summary })); } catch (e) { return fail(e); }
  });

  server.registerTool('get_approval', {
    title: 'Check an approval',
    description: 'Current status of an approval: pending, calling, approved, edited, cancelled, expired or failed.',
    inputSchema: { approval_id: z.string() },
  }, async ({ approval_id }) => {
    const a = getApproval(approval_id);
    if (!a || a.user_id !== agent.userId) return fail(new ApiError(404, 'not_found', 'approval not found'));
    return text(approvalView(a));
  });

  server.registerTool('create_task', {
    title: 'Give the assistant a task',
    description: 'Hand a task to the built-in worker. It researches, then brings the user the result or asks for approval.',
    inputSchema: { prompt: z.string(), deliver: z.enum(['call', 'sms', 'email']).optional() },
  }, async ({ prompt, deliver }) => {
    try {
      const t = createTask({ userId: agent.userId, prompt, deliver: deliver ?? 'sms', source: 'mcp', agentId: agent.agentId });
      return text({ task_id: t.id, status: t.status });
    } catch (e) { return fail(e); }
  });

  server.registerTool('get_task', {
    title: 'Check a task',
    description: 'Status and result of a task.',
    inputSchema: { task_id: z.string() },
  }, async ({ task_id }) => {
    const t = getTask(task_id);
    if (!t || t.user_id !== agent.userId) return fail(new ApiError(404, 'not_found', 'task not found'));
    return text({ task_id: t.id, status: t.status, result: t.result_json ? JSON.parse(t.result_json) : null });
  });

  return server;
}

/**
 * Remote MCP over Streamable HTTP, stateless (one server per request).
 * Auth: API key as Bearer for the hackathon; OAuth for claude.ai custom connectors is planned (docs/07, week 4).
 */
export async function mcpRoutes(app: FastifyInstance) {
  app.post('/mcp', async (req, reply) => {
    const agent = authenticateKey(req.headers.authorization);
    if (!agent) return reply.code(401).header('WWW-Authenticate', 'Bearer').send({ error: 'unauthorized' });
    if (agent.policy.paused) return reply.code(403).send({ error: PAUSED });
    const server = buildServer(agent);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.raw.on('close', () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    reply.hijack();
    await transport.handleRequest(req.raw, reply.raw, req.body);
  });
  const notAllowed = { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null };
  app.get('/mcp', async (_req, reply) => reply.code(405).send(notAllowed));
  app.delete('/mcp', async (_req, reply) => reply.code(405).send(notAllowed));
}
