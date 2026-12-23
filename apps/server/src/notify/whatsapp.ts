import { config } from '../config.ts';
import { all, now, one, run } from '../db/index.ts';

/**
 * WhatsApp only lets a business write freely for 24 hours after the user's last message. After that, only messages
 * approved by WhatsApp ("templates") arrive. So kerr sends a short template that says there is something to see, keeps
 * the real message, and delivers it as soon as the user replies with anything.
 */
const WINDOW_MS = 23.5 * 3600_000;
const NUDGE_GAP_MS = 12 * 3600_000;

/** Remembers that the user wrote on WhatsApp just now, which opens the window for free-form messages. */
export const heardOnWhatsApp = (userId: string) => run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', `wa-in:${userId}`, now());

export function whatsAppOpen(userId: string) {
  if (config.MESSAGE_CHANNEL !== 'whatsapp') return false;
  const last = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', `wa-in:${userId}`)?.value
    ?? one<{ at: string | null }>("SELECT MAX(created_at) at FROM tasks WHERE user_id = ? AND source = 'whatsapp'", userId)?.at;
  return !!last && Date.parse(last) > Date.now() - WINDOW_MS;
}

/** Outside the window, and there are approved templates to use instead. */
export const mustNudge = (userId: string) => config.MESSAGE_CHANNEL === 'whatsapp' && !!config.TWILIO_TEMPLATE_UPDATE && !whatsAppOpen(userId);

/** Keeps a message for when the user replies. */
export const holdMessage = (userId: string, text: string) => run('INSERT INTO held_messages (user_id, text) VALUES (?,?)', userId, text);

const nudgeKey = (userId: string) => `wa-nudge:${userId}`;
/** True at most once per 12 hours, so several waiting messages bring one template, not many. */
export function claimNudge(userId: string): boolean {
  const last = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', nudgeKey(userId))?.value;
  if (last && Date.parse(last) > Date.now() - NUDGE_GAP_MS) return false;
  run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', nudgeKey(userId), now());
  return true;
}

/** The user is back: everything that was kept, oldest first, and a clean start for the next nudge. */
export function takeHeld(userId: string): string[] {
  run('DELETE FROM kv WHERE key = ?', nudgeKey(userId));
  const rows = all<{ id: number; text: string }>('SELECT id, text FROM held_messages WHERE user_id = ? ORDER BY id', userId);
  if (rows.length) run('DELETE FROM held_messages WHERE user_id = ? AND id <= ?', userId, rows.at(-1)!.id);
  return rows.map((r) => r.text);
}

/** "Show me", "yes" or "hi" in reply to a notice only opens the conversation; it doesn't ask for anything. */
export const isJustOpening = (text: string) => /^\W*(show( me| it)?|see it|yes|y|no|ok(ay)?|sure|hi|hey|hello|thanks?)?\W*$/i.test(text.trim());
