import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config, publicUrl } from '../config.ts';
import { all, now, one, run } from '../db/index.ts';
import { continueTask, taskEvent } from '../agent/tasks.ts';
import { checkApps } from '../core/limits.ts';
import { enqueue, registerJob } from '../jobs/queue.ts';
import { messageUser } from '../notify/index.ts';
import { appName, apps } from './apps.ts';
import { activeConnections, forgetConnections } from './tools.ts';
import { advanceSetupForUser } from '../goals/index.ts';

/**
 * Connect an app from anywhere: a call, a task, or the dashboard. kerr sends a one-use link to the user's
 * phone; the link opens the app's sign-in (Composio), a watcher notices when the connection is live, and
 * any task waiting for it carries on by itself.
 */
const TTL_MINUTES = 15;
const WATCH_EVERY_S = 10;

interface Link { token: string; user_id: string; toolkit: string; task_id: string | null; status: 'sent' | 'opened' | 'connected' | 'expired'; expires_at: string }

const linkUrl = (token: string) => (config.PUBLIC_BASE_URL ? publicUrl(`/c/${token}`) : `http://localhost:${config.PORT}/c/${token}`);

function createLink(userId: string, toolkit: string, taskId?: string | null): string {
  const token = randomBytes(18).toString('base64url');
  run('INSERT INTO connect_links (token, user_id, toolkit, task_id, expires_at) VALUES (?,?,?,?,?)',
    token, userId, toolkit, taskId ?? null, new Date(Date.now() + TTL_MINUTES * 60_000).toISOString());
  return token;
}

const roomFor = async (userId: string, toolkit: string) => checkApps(userId, toolkit, (await activeConnections(userId).catch(() => [])).map((c) => c.toolkit));

/** Sends a sign-in link to the user's phone, reusing a live one for the same app so they're never spammed. */
export async function offerConnect(userId: string, toolkit: string, taskId?: string | null) {
  if (!apps().configured) return null;
  const live = one<Link>("SELECT * FROM connect_links WHERE user_id = ? AND toolkit = ? AND status IN ('sent','opened') AND expires_at > ?", userId, toolkit, now());
  if (live) {
    if (taskId && !live.task_id) run('UPDATE connect_links SET task_id = ? WHERE token = ?', taskId, live.token);
    return { url: linkUrl(live.token), channel: 'already_sent' as const };
  }
  await roomFor(userId, toolkit);
  const url = linkUrl(createLink(userId, toolkit, taskId));
  const channel = await messageUser(userId, `kerr: tap to connect ${appName(toolkit)}: ${url}\nOne use, expires in ${TTL_MINUTES} minutes.`, { subject: `Connect ${appName(toolkit)}` });
  return { url, channel };
}

/** Starts the sign-in for a link and begins watching for the connection. Returns the provider's sign-in URL. */
async function open(link: Link): Promise<string | null> {
  const { redirect_url } = await apps().connect(link.user_id, link.toolkit);
  run("UPDATE connect_links SET status = 'opened' WHERE token = ?", link.token);
  enqueue('connect.watch', { token: link.token }, { delaySeconds: WATCH_EVERY_S });
  return redirect_url;
}

/** Dashboard "Sign in here": same watcher, so waiting tasks resume however the user connects. */
export async function connectInBrowser(userId: string, toolkit: string) {
  await roomFor(userId, toolkit);
  const token = createLink(userId, toolkit);
  return { redirect_url: await open(one<Link>('SELECT * FROM connect_links WHERE token = ?', token)!) };
}

function resumeWaitingTasks(userId: string, toolkit: string) {
  for (const t of all<{ id: string }>("SELECT id FROM tasks WHERE user_id = ? AND status = 'waiting_connection'", userId)) {
    taskEvent(t.id, 'note', `${appName(toolkit)} connected; carrying on`);
    continueTask(t.id);
  }
}

export function registerConnectJobs() {
  registerJob('connect.watch', async ({ token }) => {
    const link = one<Link>('SELECT * FROM connect_links WHERE token = ?', token);
    if (!link || link.status !== 'opened') return;
    forgetConnections(link.user_id);
    const connected = await activeConnections(link.user_id, true).catch(() => []);
    if (connected.some((c) => c.toolkit === link.toolkit)) {
      run("UPDATE connect_links SET status = 'connected', connected_at = ? WHERE token = ?", now(), token);
      await messageUser(link.user_id, `kerr: ${appName(link.toolkit)} is connected.`, { subject: `${appName(link.toolkit)} connected` }).catch(() => {});
      resumeWaitingTasks(link.user_id, link.toolkit);
      await advanceSetupForUser(link.user_id).catch(() => {});
      return;
    }
    if (link.expires_at < now()) { run("UPDATE connect_links SET status = 'expired' WHERE token = ?", token); return; }
    enqueue('connect.watch', { token }, { delaySeconds: WATCH_EVERY_S });
  });
}

/** A small page for links opened from a message. */
export const page = (title: string, body: string, more = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="margin:0;min-height:100dvh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#fbfaf8;color:#24222c">
<main style="max-width:360px;padding:24px;text-align:center"><h1 style="font-size:22px;font-weight:500">${title}</h1><p style="color:#4d4a58">${body}</p>${more}</main></body></html>`;

/** Public route: the link in the message. No dashboard token; the unguessable, expiring token is the credential. */
export async function connectRoutes(app: FastifyInstance) {
  app.get<{ Params: { token: string } }>('/c/:token', async (req, reply) => {
    const link = one<Link>('SELECT * FROM connect_links WHERE token = ?', req.params.token);
    if (!link || link.status === 'connected' || link.status === 'expired' || link.expires_at < now()) {
      return reply.code(410).type('text/html').send(page('This link has expired', 'Ask kerr for a new one, or connect the app from your dashboard.'));
    }
    const url = await open(link);
    return url ? reply.redirect(url) : reply.code(502).type('text/html').send(page('Sign-in is unavailable', 'Please try again in a minute.'));
  });
}
