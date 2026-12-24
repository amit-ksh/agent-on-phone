import type { When } from '../core/clock.ts';
import { now, one, run } from '../db/index.ts';
import { apps } from '../integrations/apps.ts';
import { enqueue } from '../jobs/queue.ts';

/** Jobs that start when an email arrives. The user asked for exactly this, and only matching emails are read. */
const POLL_S = 5 * 60;
export function watchMail() {
  if (!one("SELECT 1 FROM jobs WHERE kind = 'mail.poll' AND done_at IS NULL AND attempts = 0")) enqueue('mail.poll', {}, { delaySeconds: POLL_S, maxAttempts: 3 });
}

interface Mail { messageId?: string; sender?: string; subject?: string; messageText?: string; preview?: { body?: string } }
const plain = (s: string) => s.replace(/["(){}\\]/g, ' ').trim();

/** Matching emails that weren't there before. The first look only remembers what is already there. */
export async function mailSince(userId: string, goalId: string, w: Extract<When, { type: 'email' }>): Promise<string[]> {
  const query = [w.from && `from:(${plain(w.from)})`, w.about && plain(w.about), 'newer_than:2d'].filter(Boolean).join(' ');
  const r = await apps().execute(userId, 'GMAIL_FETCH_EMAILS', { query, max_results: 10 });
  if (!r.successful) throw new Error(r.error ?? 'Gmail did not answer');
  const found = ((r.data as { messages?: Mail[] } | null)?.messages ?? []).filter((m) => m.messageId);
  const key = `mail-seen:${goalId}`;
  const before = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)?.value;
  const seen = new Set<string>(before ? (JSON.parse(before) as { ids: string[] }).ids : []);
  const fresh = before ? found.filter((m) => !seen.has(m.messageId!)) : [];
  run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify({ at: now(), ids: [...new Set([...found.map((m) => m.messageId!), ...seen])].slice(0, 100) }));
  return fresh.map((m) => `Email from ${m.sender ?? 'someone'}: "${m.subject ?? ''}". ${(m.messageText ?? m.preview?.body ?? '').replace(/\s+/g, ' ').slice(0, 700)}`);
}
