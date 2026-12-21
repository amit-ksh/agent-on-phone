import { CreateApprovalRequest } from '@pah/core';
import { createApproval } from '../approvals/engine.ts';
import { ApiError } from '../core/errors.ts';
import type { AgentPolicy } from '../core/apikeys.ts';
import { executeApproval } from '../executors/index.ts';
import { apps } from './apps.ts';

export interface UseAppInput {
  userId: string; agentId?: string; taskId?: string; policy?: AgentPolicy;
  tool: string; toolkit?: string; arguments: Record<string, unknown>; summary: string; expires_in?: number;
  /** Hold the call: a goal's daily review call goes through everything at once. */
  deferCall?: boolean;
}

/**
 * One entry point for connected-app actions (worker, MCP, REST).
 * Read-only tools run now and return their result. Anything else becomes an approval and the user is phoned.
 */
export async function useApp(i: UseAppInput) {
  const toolkit = i.toolkit ?? (await apps().getTool(i.tool))?.toolkit;
  if (!toolkit) throw new ApiError(422, 'unknown_tool', `unknown tool ${i.tool}`);
  const req = CreateApprovalRequest.parse({
    summary: i.summary,
    action: { type: 'tool_call', payload: { toolkit, tool: i.tool, arguments: i.arguments } },
    expires_in: i.expires_in ?? 6 * 3600,
  });
  const a = await createApproval({ ...req, userId: i.userId, agentId: i.agentId, taskId: i.taskId, policy: i.policy, inline: true, deferCall: i.deferCall });
  if (a.tier === 'low') {
    const execution = await executeApproval(a.id, a.action_hash);
    return { status: 'done' as const, approval_id: a.id, tier: a.tier, result: execution };
  }
  return { status: 'pending_approval' as const, approval_id: a.id, tier: a.tier, risk_reasons: JSON.parse(a.risk_reasons_json) as string[] };
}

/** Compact tool descriptions for an LLM or agent choosing what to call. */
export async function findTools(toolkits: string[], search?: string, limit = 12) {
  const list = await apps().listTools({ toolkits, search, limit });
  return list.map((t) => ({
    tool: t.slug,
    toolkit: t.toolkit,
    description: t.description.slice(0, 220),
    required: t.input.required ?? [],
    arguments: Object.fromEntries(Object.entries(t.input.properties ?? {}).slice(0, 15).map(([k, v]) => [k, `${v.type ?? 'any'}${v.description ? ': ' + v.description.slice(0, 90) : ''}`])),
  }));
}
