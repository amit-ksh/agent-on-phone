import type { FastifyInstance } from 'fastify';
import { Webhook } from 'svix';
import { config } from '../config.ts';
import { newId, one, run } from '../db/index.ts';
import { taskEvent } from '../agent/tasks.ts';
import { answerMessage, readEmailFiles, type EmailAttachment } from '../goals/inbound.ts';
import { enqueue, registerJob } from '../jobs/queue.ts';
import { messageUser } from '../notify/index.ts';
import { userByEmail } from '../core/users.ts';

/** What they wrote. In a reply the subject is only a copy of the old one, and would hide a plain "yes" or "the second one". */
const wordsOf = (m: { subject?: string; extracted_text?: string; text?: string }) => { const body = String(m.extracted_text ?? m.text ?? '').trim(); return /^\s*(re|aw|sv|antw|rv)\s*:/i.test(m.subject ?? '') && body ? body : `${m.subject ?? ''}\n\n${body}`.trim(); };

export const senderOf = (from: string) => (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();

/**
 * Whether the address an email says it's from is really where it came from. Anyone can write any "from", so mail is
 * someone's only if their domain signed it or vouches for the server that sent it.
 */
export function provenSender(m: { from?: unknown; labels?: unknown; authentication_results?: { dmarc?: string; dkim?: string; dkim_domain?: string; spf?: string; spf_domain?: string } | null }): boolean {
  if (Array.isArray(m.labels) && m.labels.includes('unauthenticated')) return false;
  const a = m.authentication_results, domain = senderOf(String(m.from ?? '')).split('@')[1] ?? '';
  const same = (d?: string) => !!d && !!domain && (domain === d || domain.endsWith(`.${d}`));
  return a?.dmarc === 'pass' || (a?.dkim === 'pass' && same(a.dkim_domain)) || (a?.spf === 'pass' && same(a.spf_domain));
}

const DAY_MS = 24 * 3600_000;
/** Tells someone, at most once a day, that an email in their name was left alone. It may be theirs, sent through an odd server. */
async function leftAlone(userId: string) {
  const key = `mail-unproven:${userId}`, last = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)?.value;
  if (last && Date.parse(last) > Date.now() - DAY_MS) return;
  run('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)', key, new Date().toISOString());
  await messageUser(userId, "Agent-O-Phone: I got an email that says it's from you, but I couldn't check that it really is, so I did nothing with it. If it was you, send it to me here instead.").catch(() => {});
}

/** Turns an email from the user, with its attachments, into a goal answer or a task. */
export function registerEmailJobs() {
  registerJob('email.inbound', async (p: { userId: string; text: string; inboxId: string; messageId: string; attachments: EmailAttachment[] }) => {
    const files = p.attachments.length ? await readEmailFiles(p.inboxId, p.messageId, p.attachments) : [];
    await answerMessage(p.inboxId && p.messageId ? { by: 'email', inbox: p.inboxId, message: p.messageId } : undefined, p.userId, p.text, files, 'email');
  });
}

/**
 * AgentMail inbound email (svix-signed). Replies on a thread we started attach to that task as facts.
 * New mail creates a task only for the user whose confirmed address it comes from; email never approves anything.
 */
export async function webhookRoutes(app: FastifyInstance) {
  app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));
    scope.post('/webhooks/agentmail', async (req, reply) => {
      const raw = req.body as string;
      // Without the secret we can't tell AgentMail from anyone else, so nothing is accepted.
      if (!config.AGENTMAIL_WEBHOOK_SECRET && config.NODE_ENV !== 'test') return reply.code(503).send({ error: 'AGENTMAIL_WEBHOOK_SECRET is not set (pnpm agentmail:setup)' });
      let evt: any;
      try {
        // Throws when the signature is wrong. It only checks; what was signed is read from the text itself.
        if (config.AGENTMAIL_WEBHOOK_SECRET) new Webhook(config.AGENTMAIL_WEBHOOK_SECRET).verify(raw, Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])));
        evt = JSON.parse(raw);
      } catch {
        return reply.code(400).send({ error: 'bad signature' });
      }
      if (evt.event_type !== 'message.received') return reply.code(204).send();
      const m = evt.message ?? {};
      // AgentMail redelivers when it doesn't get an answer in time; the same email must not become two tasks.
      if (m.message_id && one("SELECT 1 FROM messages WHERE provider_message_id = ? AND direction = 'inbound'", m.message_id)) return reply.code(204).send();
      // The address itself, not the display name: "sam@acme.com" <someone@else.com> is someone else.
      const user = userByEmail(senderOf(String(m.from ?? '')));
      const thread = one<{ task_id: string | null; user_id: string }>("SELECT task_id, user_id FROM messages WHERE provider_thread_id = ? AND direction = 'outbound' LIMIT 1", m.thread_id ?? null);
      run('INSERT INTO messages (id, user_id, task_id, channel, direction, provider_message_id, provider_thread_id, counterparty, subject, body) VALUES (?,?,?,?,?,?,?,?,?,?)',
        newId('msg'), thread?.user_id ?? user?.id ?? null, thread?.task_id ?? null, 'email', 'inbound', m.message_id ?? null, m.thread_id ?? null, String(m.from ?? '').slice(0, 300), m.subject ?? null, String(m.extracted_text ?? m.text ?? '').slice(0, 20_000));
      if (thread?.task_id) taskEvent(thread.task_id, 'note', `Reply received from ${m.from}`, { subject: m.subject });
      else if (user && !provenSender(m)) await leftAlone(user.id);
      else if (user) {
        // Reading attachments can take a while, so it happens in a job and the webhook answers at once.
        enqueue('email.inbound', { userId: user.id, text: wordsOf(m).slice(0, 4000), inboxId: m.inbox_id, messageId: m.message_id, attachments: m.attachments ?? [] }, { maxAttempts: 2 });
      }
      return reply.code(204).send();
    });
  });
}
