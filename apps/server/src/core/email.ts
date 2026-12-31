import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config, publicUrl } from '../config.ts';
import { audit, one, run } from '../db/index.ts';
import { agentmail } from '../executors/email.ts';
import { page } from '../integrations/connect.ts';
import { ApiError } from './errors.ts';
import { getUser, userByEmail } from './users.ts';

/**
 * A new email address is used only after its owner opens a link sent to it. Otherwise a typo, or someone else's address,
 * would get one person's reports, and mail from that address would count as theirs.
 */
const TTL_MS = 24 * 3600_000;
const GAP_MS = 60_000;
interface Pending { userId: string; email: string; expires: number }
const key = (token: string) => `email:${createHash('sha256').update(token).digest('hex')}`;
const mine = "key LIKE 'email:%' AND json_extract(value, '$.userId') = ?";
const pending = (token: string) => { const r = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', key(token)); const p = r && (JSON.parse(r.value) as Pending); return p && p.expires > Date.now() ? p : undefined; };

/** The address waiting to be confirmed, to show in the dashboard. */
export const pendingEmail = (userId: string) => one<{ email: string }>(`SELECT json_extract(value, '$.email') email FROM kv WHERE ${mine} AND json_extract(value, '$.expires') > ?`, userId, Date.now())?.email ?? null;

const sendLink = async (to: string, url: string) => {
  if (!config.AGENTMAIL_API_KEY || !config.AGENTMAIL_OUTBOUND_INBOX_ID) throw new Error('email is not set up');
  await agentmail().inboxes.messages.send(config.AGENTMAIL_OUTBOUND_INBOX_ID, { to: [to], subject: 'Confirm your email for Agent-O-Phone', text: `Open this link to use this address with your Agent-O-Phone account:\n${url}\n\nIt works for 24 hours. If you didn't ask for this, ignore this email.\n\n--\nAgent-O-Phone, your AI assistant` });
};

export async function changeEmail(userId: string, email: string, send = sendLink) {
  if (email === (getUser(userId)!.email ?? '')) return;
  if (!email) { run(`DELETE FROM kv WHERE ${mine}`, userId); run('UPDATE users SET email = NULL WHERE id = ?', userId); return; }
  if (one(`SELECT 1 FROM kv WHERE ${mine} AND json_extract(value, '$.expires') > ?`, userId, Date.now() + TTL_MS - GAP_MS)) throw new ApiError(429, 'too_soon', 'A link was just sent. Wait a minute before trying another address.');
  run(`DELETE FROM kv WHERE ${mine}`, userId);
  const token = randomBytes(24).toString('base64url');
  run('INSERT INTO kv (key, value) VALUES (?, ?)', key(token), JSON.stringify({ userId, email, expires: Date.now() + TTL_MS } satisfies Pending));
  try { await send(email, config.PUBLIC_BASE_URL ? publicUrl(`/e/${token}`) : `http://localhost:${config.PORT}/e/${token}`); }
  catch { run('DELETE FROM kv WHERE key = ?', key(token)); throw new ApiError(502, 'not_sent', "I couldn't send a link to that address. Check it and try again."); }
}

export async function emailRoutes(app: FastifyInstance) {
  const gone = () => page('This link has expired', 'Add your email again in your dashboard to get a new one.');
  // Mail programs open links by themselves, so confirming takes a press of the button.
  app.get<{ Params: { token: string } }>('/e/:token', async (req, reply) => reply.type('text/html').send(pending(req.params.token)
    ? page('Use this email with Agent-O-Phone?', 'Reports go here, and mail from this address counts as yours.', '<form method="post"><button style="margin-top:12px;padding:12px 20px;border:0;border-radius:999px;background:#24222c;color:#fff;font:inherit;cursor:pointer">Yes, use it</button></form>')
    : gone()));
  app.post<{ Params: { token: string } }>('/e/:token', async (req, reply) => {
    reply.type('text/html');
    const p = pending(req.params.token);
    if (!p) return reply.code(410).send(gone());
    const other = userByEmail(p.email);
    if (other && other.id !== p.userId) return reply.code(409).send(page('This email is in use', 'It belongs to another Agent-O-Phone account. Remove it there first.'));
    run('DELETE FROM kv WHERE key = ?', key(req.params.token));
    run('UPDATE users SET email = ? WHERE id = ?', p.email, p.userId);
    audit({ userId: p.userId, event: 'email.confirmed', actor: 'user', channel: 'email' });
    return reply.send(page('All set', 'You can close this page.'));
  });
}
