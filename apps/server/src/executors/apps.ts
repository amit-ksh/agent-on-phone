import type { Action } from '@pah/core';
import { apps } from '../integrations/apps.ts';

const MAX_RESULT = 16_000;

/** Runs an approved connected-app tool for exactly the user who approved it. */
export async function runApprovedTool(userId: string, action: Extract<Action, { type: 'tool_call' }>) {
  const r = await apps().execute(userId, action.payload.tool, action.payload.arguments);
  let data: unknown = r.data;
  const json = JSON.stringify(data ?? null);
  if (json.length > MAX_RESULT) data = { truncated: true, preview: json.slice(0, MAX_RESULT) };
  return { status: r.successful ? 'succeeded' : 'failed', tool: action.payload.tool, data, error: r.error, log_id: r.log_id };
}
