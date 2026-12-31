import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config.ts';
import { newId, one, run } from '../db/index.ts';

const hashKey = (key: string) => createHmac('sha256', config.API_KEY_PEPPER).update(key).digest('hex');

/** Creates an agent connection and its first key. The plaintext key is returned once and never stored. */
export function createAgentWithKey(userId: string, name: string, policy: object = {}) {
  const agentId = newId('agt');
  run('INSERT INTO agents (id, user_id, name, policy_json) VALUES (?,?,?,?)', agentId, userId, name, JSON.stringify(policy));
  return { agentId, ...createKey(agentId) };
}

export function createKey(agentId: string) {
  const key = `pah_live_${randomBytes(24).toString('base64url')}`;
  const id = newId('key');
  run('INSERT INTO api_keys (id, agent_id, key_hash, prefix) VALUES (?,?,?,?)', id, agentId, hashKey(key), key.slice(0, 13));
  return { keyId: id, key };
}

export interface AgentAuth { agentId: string; userId: string; agentName: string; policy: AgentPolicy; keyId: string }
export interface AgentPolicy { /** The user switched it off for now; its key stays. */ paused?: boolean; max_amount_cents?: number; allowed_actions?: string[]; allowed_recipients?: string[]; allowed_toolkits?: string[] }

export function authenticateKey(header: string | undefined): AgentAuth | null {
  const m = header?.match(/^Bearer\s+(pah_live_[A-Za-z0-9_-]+)$/);
  if (!m) return null;
  const h = hashKey(m[1]!);
  const row = one<{ key_id: string; key_hash: string; agent_id: string; user_id: string; name: string; policy_json: string }>(
    `SELECT k.id key_id, k.key_hash, a.id agent_id, a.user_id, a.name, a.policy_json
       FROM api_keys k JOIN agents a ON a.id = k.agent_id
      WHERE k.key_hash = ? AND k.revoked_at IS NULL AND a.status = 'active'`, h);
  if (!row || !timingSafeEqual(Buffer.from(row.key_hash), Buffer.from(h))) return null;
  run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', new Date().toISOString(), row.key_id);
  return { agentId: row.agent_id, userId: row.user_id, agentName: row.name, policy: JSON.parse(row.policy_json), keyId: row.key_id };
}

/** Pauses or resumes one agent. Its other limits stay as they are. */
export const setAgentPaused = (userId: string, agentId: string, paused: boolean) =>
  run("UPDATE agents SET policy_json = json_set(policy_json, '$.paused', json(?)) WHERE id = ? AND user_id = ? AND status = 'active'", paused ? 'true' : 'false', agentId, userId).changes === 1;
export const PAUSED = 'The user paused this agent. Stop, and tell them they can resume it in their Agent-O-Phone dashboard.';

export function revokeAgent(userId: string, agentId: string): boolean {
  const t = new Date().toISOString();
  if (run("UPDATE agents SET status = 'revoked' WHERE id = ? AND user_id = ?", agentId, userId).changes !== 1) return false;
  run('UPDATE api_keys SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL', t, agentId);
  return true;
}
