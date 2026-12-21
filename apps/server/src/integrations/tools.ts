import type { z } from 'zod';
import type { ToolCallPayload } from '@pah/core';
import { ApiError } from '../core/errors.ts';
import { apps, checkArguments, type Connection, type ToolMeta } from './apps.ts';

type Payload = z.infer<typeof ToolCallPayload>;

const connCache = new Map<string, { at: number; list: Connection[] }>();

/** The user's active app connections, cached briefly so a burst of requests doesn't hammer Composio. */
export async function activeConnections(userId: string, fresh = false): Promise<Connection[]> {
  const hit = connCache.get(userId);
  if (!fresh && hit && Date.now() - hit.at < 30_000) return hit.list;
  const list = (await apps().connections(userId)).filter((c) => c.status === 'ACTIVE');
  connCache.set(userId, { at: Date.now(), list });
  return list;
}
export const forgetConnections = (userId: string) => connCache.delete(userId);

/**
 * Validates a tool_call before anyone is phoned: the tool must exist, belong to the named toolkit,
 * have valid arguments, and the user must have that app connected. Returns the provider's hints for risk.
 */
export async function prepareToolCall(userId: string, p: Payload): Promise<{ meta: ToolMeta }> {
  if (!apps().configured) throw new ApiError(503, 'apps_unavailable', 'connected apps are not configured on this server');
  const meta = await apps().getTool(p.tool);
  if (!meta) throw new ApiError(422, 'unknown_tool', `unknown tool ${p.tool}`);
  if (meta.toolkit !== p.toolkit) throw new ApiError(422, 'invalid_request', `${p.tool} belongs to ${meta.toolkit}, not ${p.toolkit}`);
  const bad = checkArguments(meta, p.arguments);
  if (bad) throw new ApiError(422, 'invalid_request', bad);
  const connected = await activeConnections(userId);
  if (!connected.some((c) => c.toolkit === p.toolkit)) throw new ApiError(409, 'app_not_connected', `connect ${p.toolkit} on the Connect screen first`);
  return { meta };
}
