import type { FastifyInstance } from 'fastify';
import { Webhook } from 'svix';
import { config } from '../config.ts';
import { newId, one, run } from '../db/index.ts';
import { taskEvent } from '../agent/tasks.ts';
import { handleUserMessage } from '../goals/inbound.ts';
import { messageUser } from '../notify/index.ts';
import { OWNER_ID } from '../core/users.ts';

/**
 * AgentMail inbound email (svix-signed). Replies on a thread we started attach to that task as facts.
 * New mail creates a task only from the owner's verified address; email never approves anything.
 */
export async function webhookRoutes(app: FastifyInstance) {
  app.register(async (scope) => {
    scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));
    scope.post('/webhooks/agentmail', async (req, reply) => {
      const raw = req.body as string;
      let evt: any;
      try {
        evt = config.AGENTMAIL_WEBHOOK_SECRET
          ? new Webhook(config.AGENTMAIL_WEBHOOK_SECRET).verify(raw, Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])))
          : JSON.parse(raw);
      } catch {
        return reply.code(400).send({ error: 'bad signature' });
      }
      if (evt.event_type !== 'message.received') return reply.code(204).send();
      const m = evt.message ?? {};
      const thread = one<{ task_id: string | null; user_id: string }>("SELECT task_id, user_id FROM messages WHERE provider_thread_id = ? AND direction = 'outbound' LIMIT 1", m.thread_id);
      run('INSERT INTO messages (id, user_id, task_id, channel, direction, provider_message_id, provider_thread_id, counterparty, subject, body) VALUES (?,?,?,?,?,?,?,?,?,?)',
        newId('msg'), thread?.user_id ?? OWNER_ID, thread?.task_id ?? null, 'email', 'inbound', m.message_id ?? null, m.thread_id ?? null, String(m.from ?? '').slice(0, 300), m.subject ?? null, String(m.extracted_text ?? m.text ?? '').slice(0, 20_000));
      if (thread?.task_id) taskEvent(thread.task_id, 'note', `Reply received from ${m.from}`, { subject: m.subject });
      else if (config.OWNER_EMAIL && String(m.from ?? '').toLowerCase().includes(config.OWNER_EMAIL.toLowerCase())) {
        // TODO(week 4): require passing SPF/DKIM before accepting (docs/09).
        const answer = await handleUserMessage(OWNER_ID, `${m.subject ?? ''}\n\n${m.extracted_text ?? m.text ?? ''}`.slice(0, 4000), [], 'email');
        if (answer) await messageUser(OWNER_ID, answer).catch(() => {});
      }
      return reply.code(204).send();
    });
  });
}
