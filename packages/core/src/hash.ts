import { createHash } from 'node:crypto';
import type { Action } from './actions.ts';

/**
 * Canonical JSON: object keys sorted, no whitespace, undefined dropped.
 * Two actions that mean the same thing always hash the same; any edit changes the hash.
 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('non-finite number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalize(v === undefined ? null : v)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`).join(',')}}`;
}

export function actionHash(action: Action): string {
  return `sha256:${createHash('sha256').update(canonicalize(action)).digest('hex')}`;
}
