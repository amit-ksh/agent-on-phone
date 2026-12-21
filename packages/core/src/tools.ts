import type { RiskTier, SafetyPreset } from './risk.ts';

/**
 * Risk for connected-app tools (Composio slugs such as GITHUB_MERGE_A_PULL_REQUEST).
 *
 * The server combines two signals and always keeps the stricter one:
 *  1. the verbs in the tool slug (our own rules, which an agent cannot change), and
 *  2. the provider's hints (readOnlyHint, destructiveHint, ...), fetched by the server, never sent by the agent.
 * A tool is only low risk when BOTH say it only reads. Anything we cannot classify is high risk.
 */

const HIGH_VERBS = new Set([
  'DELETE', 'REMOVE', 'DESTROY', 'PURGE', 'TRASH', 'ERASE', 'WIPE', 'TRUNCATE', 'DROP',
  'MERGE', 'DEPLOY', 'PROMOTE', 'ROLLBACK', 'REVERT', 'FORCE', 'TRANSFER',
  'PAY', 'PAYMENT', 'PAYOUT', 'REFUND', 'CHARGE', 'CAPTURE', 'WITHDRAW', 'PURCHASE', 'BUY', 'CHECKOUT',
  'REVOKE', 'CANCEL', 'TERMINATE', 'SUSPEND', 'BAN', 'KICK', 'DISABLE', 'DEACTIVATE',
]);

/** Writes that touch access or credentials are high risk; reading them is judged like any other read. */
const SENSITIVE_NOUNS = new Set([
  'PASSWORD', 'PERMISSION', 'PERMISSIONS', 'COLLABORATOR', 'COLLABORATORS', 'OWNERSHIP', 'ROLE', 'ROLES', 'ADMIN',
  'SECRET', 'SECRETS', 'TOKEN', 'TOKENS', 'KEY', 'KEYS', 'WEBHOOK', 'WEBHOOKS', 'MEMBER', 'MEMBERS', 'BILLING', 'PLAN', 'SUBSCRIPTION',
]);

const WRITE_VERBS = new Set([
  'CREATE', 'SEND', 'POST', 'REPLY', 'FORWARD', 'UPDATE', 'EDIT', 'PATCH', 'SET', 'ADD', 'INSERT', 'APPEND', 'UPLOAD',
  'SCHEDULE', 'INVITE', 'COMMENT', 'STAR', 'UNSTAR', 'LABEL', 'MOVE', 'COPY', 'RENAME', 'ARCHIVE', 'ASSIGN', 'CLOSE',
  'REOPEN', 'PIN', 'UNPIN', 'REACT', 'MARK', 'SHARE', 'PUBLISH', 'SUBMIT', 'START', 'STOP', 'RUN', 'TRIGGER', 'EXECUTE',
  'BATCH', 'UPSERT', 'REPLACE', 'WRITE', 'MODIFY', 'CHANGE', 'ENABLE', 'ACCEPT', 'DECLINE', 'APPROVE', 'RESOLVE',
  'SUBSCRIBE', 'UNSUBSCRIBE', 'FOLLOW', 'UNFOLLOW', 'JOIN', 'LEAVE', 'BOOK', 'RESERVE', 'DRAFT', 'IMPORT', 'SYNC',
]);

const READ_VERBS = new Set([
  'GET', 'LIST', 'FETCH', 'SEARCH', 'FIND', 'READ', 'RETRIEVE', 'QUERY', 'DESCRIBE', 'COUNT', 'CHECK', 'VIEW', 'LOOKUP',
  'EXPORT', 'DOWNLOAD', 'PREVIEW', 'SUMMARIZE', 'LOOK', 'SHOW', 'INSPECT',
]);

/** Toolkits where any non-read tool moves money or regulated data. */
const MONEY_TOOLKITS = new Set([
  'stripe', 'paypal', 'square', 'razorpay', 'braintree', 'wise', 'plaid', 'coinbase', 'quickbooks', 'xero', 'shopify',
  'chargebee', 'recurly', 'paddle', 'mercury', 'brex', 'ramp', 'adyen', 'lemon_squeezy', 'gumroad',
]);

/** Toolkits that run code or infrastructure: writes there are high risk too. */
const INFRA_TOOLKITS = new Set(['vercel', 'render', 'netlify', 'heroku', 'aws', 'gcp', 'azure', 'cloudflare', 'supabase', 'digitalocean', 'kubernetes', 'flyio']);

export interface ToolRisk { tier: RiskTier; reasons: string[]; kind: 'read' | 'write' | 'high' | 'unknown' }

export function classifyTool(input: { toolkit: string; tool: string; tags?: readonly string[]; preset: SafetyPreset }): ToolRisk {
  const words = input.tool.toUpperCase().split('_').slice(1); // drop the toolkit prefix
  const tags = new Set(input.tags ?? []);
  const toolkit = input.toolkit.toLowerCase();
  const reasons: string[] = [];

  const highWord = words.find((w) => HIGH_VERBS.has(w));
  const hasWrite = words.some((w) => WRITE_VERBS.has(w));
  const hasRead = words.some((w) => READ_VERBS.has(w));

  if (highWord) reasons.push(`"${highWord.toLowerCase()}" action`);
  if (tags.has('destructiveHint')) reasons.push('the app marks this tool as destructive');
  if (highWord || tags.has('destructiveHint')) return { tier: 'high', reasons, kind: 'high' };

  const readOnly = hasRead && !hasWrite && tags.has('readOnlyHint');
  if (readOnly) {
    // Reading private data still leaves the app, so cautious users get a call for reads too.
    if (input.preset === 'cautious') return { tier: 'medium', reasons: ['reads your data (cautious mode)'], kind: 'read' };
    return { tier: 'low', reasons: ['read-only'], kind: 'read' };
  }

  if (hasWrite || tags.has('createHint') || tags.has('updateHint')) {
    const sensitive = words.find((w) => SENSITIVE_NOUNS.has(w));
    if (sensitive) return { tier: 'high', reasons: [`changes ${sensitive.toLowerCase()} settings`], kind: 'high' };
    if (MONEY_TOOLKITS.has(toolkit) || tags.has('payments')) return { tier: 'high', reasons: ['money or billing app'], kind: 'high' };
    if (INFRA_TOOLKITS.has(toolkit)) return { tier: 'high', reasons: ['changes live infrastructure'], kind: 'high' };
    return { tier: 'medium', reasons: [`${toolkit}: ${words.join(' ').toLowerCase()}`], kind: 'write' };
  }

  return { tier: 'high', reasons: ['unrecognised tool: treated as high risk'], kind: 'unknown' };
}
