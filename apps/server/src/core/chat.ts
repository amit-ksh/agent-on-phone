import { all, one, run } from '../db/index.ts';
import { EXACT } from './language.ts';

/**
 * The last things the user and Agent-O-Phone said to each other, whichever way they talked. It lets "make it shorter" or "the
 * second one" mean something. Only a few days are kept, and never codes or links that open something.
 */
export interface Said { id: number; role: 'user' | 'assistant'; text: string; channel: string; created_at: string }

const KEEP = 60;
const KEEP_MS = 7 * 24 * 3600_000;
const MAX_TEXT = 1500;
const since = (ms: number) => new Date(Date.now() - ms).toISOString();

/** One-time codes and one-use links to Agent-O-Phone's own pages are worth something to whoever reads them, so they are never kept. */
const clean = (text: string) => text.replace(EXACT, '').replace(/https?:\/\/\S+\/(?:c|e|pay)\/[\w-]{16,}/g, '[link]')
  .replace(/\bcode\b[^\n]{0,40}/gi, (m) => m.replace(/\d{4,8}/g, '••••')).trim().slice(0, MAX_TEXT);

export function note(userId: string, role: Said['role'], text: string, channel: string) {
  const t = clean(text);
  if (!t) return;
  run('INSERT INTO chat (user_id, role, text, channel) VALUES (?,?,?,?)', userId, role, t, channel);
  run('DELETE FROM chat WHERE user_id = ? AND (created_at < ? OR id <= (SELECT id FROM chat WHERE user_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?))', userId, since(KEEP_MS), userId, KEEP);
}

/** Oldest first. `before` leaves out the message that is being answered now. */
export function recentChat(userId: string, o: { before?: string; hours?: number; limit?: number } = {}): Said[] {
  return all<Said>('SELECT * FROM chat WHERE user_id = ? AND created_at > ? AND created_at <= ? ORDER BY id DESC LIMIT ?',
    userId, since((o.hours ?? 24) * 3600_000), o.before ?? '9999', o.limit ?? 12).reverse();
}

/** They were talking in writing moments ago. Asking for the call itself doesn't count. */
export const justChatting = (userId: string) => recentChat(userId, { hours: 0.5, limit: 6 }).some((s) => s.channel !== 'voice' && s.role === 'user' && !/^\W*(please )?call me\b/i.test(s.text));

export const lastFromUs = (userId: string) => one<Said>("SELECT * FROM chat WHERE user_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1", userId);
const OFFER_MS = 2 * 3600_000;
/** Agent-O-Phone's last message ended with a question of its own ("Want a reminder?"), so a bare "yes" is about that. */
export function openOffer(userId: string): Said | undefined {
  const last = lastFromUs(userId);
  return last && last.created_at > since(OFFER_MS) && /[?？]\s*$/.test(last.text) ? last : undefined;
}

const HOW: Record<string, string> = { voice: ' (by phone)', email: ' (by email)' };
export const asLines = (said: Said[], max = 500) => said.map((s) => `${s.role === 'user' ? 'User' : 'Agent-O-Phone'}${HOW[s.channel] ?? ''}: ${s.text.length > max ? `${s.text.slice(0, max)}…` : s.text}`).join('\n');
