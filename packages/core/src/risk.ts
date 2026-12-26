import type { Action } from './actions.ts';
import { classifyTool } from './tools.ts';

export type RiskTier = 'low' | 'medium' | 'high';
export type SafetyPreset = 'cautious' | 'balanced' | 'custom';

export interface RiskContext {
  preset: SafetyPreset;
  /** Recipients the user has approved a send to before (lower-cased). */
  knownRecipients?: ReadonlySet<string>;
  /** Payments at or above this need the SMS code even in balanced mode. Defaults to 0 (always). */
  highAmountCents?: number;
  /** For tool_call: hints fetched by the server from the app provider (never from the agent). */
  toolTags?: readonly string[];
}

/**
 * Risk is always computed by the server from the action itself, never taken from the agent.
 * Returns the tier plus human-readable reasons (shown in the dashboard and audit log).
 */
export function classifyRisk(action: Action, ctx: RiskContext): { tier: RiskTier; reasons: string[] } {
  const reasons: string[] = [];
  switch (action.type) {
    case 'report':
      return { tier: 'low', reasons: ['read-only report'] };
    case 'payment': {
      reasons.push(`payment of ${(action.payload.amount_cents / 100).toFixed(2)} ${action.payload.currency}`);
      return { tier: 'high', reasons };
    }
    case 'delete_data':
      return { tier: 'high', reasons: ['deletes data'] };
    case 'account_change':
      return { tier: 'high', reasons: ['changes an account'] };
    case 'send_email': {
      reasons.push('sends an email');
      const known = ctx.knownRecipients ?? new Set<string>();
      const firstTime = action.payload.to.filter((r) => !known.has(r.toLowerCase()));
      if (firstTime.length) reasons.push(`first-time recipient: ${firstTime.join(', ')}`);
      return { tier: 'medium', reasons };
    }
    case 'booking':
      return { tier: ctx.preset === 'cautious' ? 'high' : 'medium', reasons: ['makes a booking'] };
    case 'post_message':
      return { tier: 'medium', reasons: ['posts a message'] };
    case 'tool_call': {
      const r = classifyTool({ toolkit: action.payload.toolkit, tool: action.payload.tool, tags: ctx.toolTags, preset: ctx.preset });
      return { tier: r.tier, reasons: r.reasons };
    }
    case 'submit_form': {
      const said = `${action.payload.button} ${action.payload.title}`;
      if (/\b(pay|buy|purchase|order|checkout|subscribe|donate|transfer|bid|delete|close my|cancel|unsubscribe|terminate)\b/i.test(said)) return { tier: 'high', reasons: [`may cost money or be hard to undo: "${action.payload.button}"`] };
      reasons.push(`sends a form to ${action.payload.site}`);
      if (action.payload.fields.some((f) => f.file)) reasons.push('includes a file');
      return { tier: ctx.preset === 'cautious' ? 'high' : 'medium', reasons };
    }
    case 'phone_call':
      return { tier: ctx.preset === 'cautious' ? 'high' : 'medium', reasons: [`phones ${action.payload.to} for you`] };
    case 'check_in_calls': // one yes for many calls to someone else: always given on a call, with the code
      return { tier: 'high', reasons: [`phones ${action.payload.to} regularly until ${action.payload.until}`] };
    case 'order': // spends money and often can't be undone: always a call plus the code
      return { tier: 'high', reasons: [`buys from ${action.payload.store_name} for ${(action.payload.total_cents / 100).toFixed(2)} ${action.payload.currency}`] };
    case 'custom':
      // Unknown action types are never low: we cannot reason about their side effects.
      return { tier: ctx.preset === 'cautious' ? 'high' : 'medium', reasons: ['custom action with unknown side effects'] };
  }
}

export const tierNeedsApproval = (t: RiskTier) => t !== 'low';
export const tierNeedsSmsCode = (t: RiskTier) => t === 'high';
