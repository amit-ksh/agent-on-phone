import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config, publicUrl } from '../config.ts';
import { all, now, one, run } from '../db/index.ts';
import { continueTask, setTaskStatus, taskEvent } from '../agent/tasks.ts';
import { checkApps } from '../core/limits.ts';
import { enqueue, registerJob } from '../jobs/queue.ts';
import { messageUser } from '../notify/index.ts';
import { appName, apps } from './apps.ts';
import { appNames, appsNamed, otherFor, whatFor } from './choose.ts';
import { activeConnections, forgetConnections } from './tools.ts';
import { advanceSetupForUser } from '../goals/index.ts';

/**
 * Connect an app from anywhere: a call, a task, or the dashboard. Agent-O-Phone sends a one-use link to the user's
 * phone; the link opens the app's sign-in (Composio), a watcher notices when the connection is live, and
 * any task waiting for it carries on by itself.
 */
const TTL_MINUTES = 15;
const WATCH_EVERY_S = 10;
/** A task that still has no app after this is over: nobody wants last month's email to go out when they do sign in. */
const WAIT_DAYS = 2;

interface Link { token: string; user_id: string; toolkit: string; task_id: string | null; status: 'sent' | 'opened' | 'connected' | 'expired'; expires_at: string }

const linkUrl = (token: string) => (config.PUBLIC_BASE_URL ? publicUrl(`/c/${token}`) : `http://localhost:${config.PORT}/c/${token}`);

function createLink(userId: string, toolkit: string, taskId?: string | null): string {
  const token = randomBytes(18).toString('base64url');
  run('INSERT INTO connect_links (token, user_id, toolkit, task_id, expires_at) VALUES (?,?,?,?,?)',
    token, userId, toolkit, taskId ?? null, new Date(Date.now() + TTL_MINUTES * 60_000).toISOString());
  return token;
}

const roomFor = async (userId: string, toolkit: string) => checkApps(userId, toolkit, (await activeConnections(userId).catch(() => [])).map((c) => c.toolkit));

const LIVE = "SELECT * FROM connect_links WHERE user_id = ? AND toolkit = ? AND status IN ('sent','opened') AND expires_at > ?";

/**
 * Sends one message with a sign-in link, reusing a live one for the same app so they're never spammed.
 * With two apps, either will do: they tap the one they use (choose.ts). `chosen`: they asked for this one themselves.
 */
export async function offerConnect(userId: string, toolkits: string | string[], taskId?: string | null, chosen = false) {
  if (!apps().configured) return null;
  const wanted = [toolkits].flat(), live = wanted.map((t) => one<Link>(LIVE, userId, t, now()));
  for (const l of live) if (l && taskId && !l.task_id) run('UPDATE connect_links SET task_id = ? WHERE token = ?', taskId, l.token);
  if (taskId) enqueue('connect.waited', { taskId }, { delaySeconds: WAIT_DAYS * 86_400 });
  if (live.every((l) => l)) return { url: linkUrl(live[0]!.token), channel: 'already_sent' as const };
  for (const t of wanted) await roomFor(userId, t);
  const urls = wanted.map((t, i) => linkUrl(live[i]?.token ?? createLink(userId, t, taskId)));
  const [app] = wanted as [string], other = chosen ? undefined : otherFor(app), why = whatFor(app), once = `for ${TTL_MINUTES} minutes`;
  const text = wanted.length > 1
    ? `to ${why}, sign in once to the one you use:\n${wanted.map((t, i) => `${appName(t)}: ${urls[i]}`).join('\n')}\nBoth are free and one is enough. The links work once, ${once}.`
    : why ? `to ${why}, sign in to ${appName(app)} once: ${urls[0]}\nIt's free. The link works once, ${once}.${other ? ` If you use ${appName(other)} instead, just tell me.` : ''}`
      : `tap to sign in to ${appName(app)}: ${urls[0]}\nThe link works once, ${once}.`;
  const channel = await messageUser(userId, `Agent-O-Phone: ${text}`, { subject: `Connect ${appNames(wanted)}`, usual: true });
  return { url: urls[0]!, channel };
}

/** Words around an app's name that say nothing else: "no, I use Outlook instead". */
const FILLER = /\b(no|nope|sorry|please|pls|i|we|only|just|use|using|have|got|my|it'?s|is|connect|with|to|on|the|a|an|instead|rather|actually|can|you|send|link|for|app|account|email|mail|calendar|one|mine|google|microsoft)\b/gi;
/**
 * "I use Outlook": they'd rather sign in to another app than the one Agent-O-Phone just asked for. Read by fixed rules, only
 * right after Agent-O-Phone asked, and only for an app that does the same job. Returns false if the message is about anything else.
 */
export async function switchApp(userId: string, text: string): Promise<boolean> {
  const named = appsNamed(text);
  if (text.length > 80 || named.length !== 1 || /\b(not|don'?t|do not|without|never)\b/i.test(text)) return false;
  const [app] = named as [string];
  if (/\p{L}/u.test(text.replace(/hotmail|office ?365|discord/gi, '').replace(new RegExp(appName(app).split(' ').join('|'), 'gi'), '').replace(FILLER, ''))) return false;
  const asked = all<Link>("SELECT * FROM connect_links WHERE user_id = ? AND status != 'connected' AND created_at > ? ORDER BY created_at DESC", userId, new Date(Date.now() - 86_400_000).toISOString())
    .find((l) => l.toolkit === app || otherFor(l.toolkit) === app);
  if (!asked) return false;
  // Asked for by name just now, so a link that is somewhere up in the chat is sent once more.
  run("UPDATE connect_links SET status = 'expired' WHERE user_id = ? AND toolkit = ? AND status = 'sent'", userId, app);
  await offerConnect(userId, app, asked.task_id, true);
  return true;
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
  registerJob('connect.waited', async ({ taskId }) => {
    if (one<{ status: string }>('SELECT status FROM tasks WHERE id = ?', taskId)?.status !== 'waiting_connection') return;
    const kits = all<{ toolkit: string }>('SELECT DISTINCT toolkit FROM connect_links WHERE task_id = ?', taskId).map((l) => l.toolkit);
    setTaskStatus(taskId, 'failed', { spoken: `I didn't do this, because ${kits.length ? appNames(kits) : 'the app it needs'} wasn't connected. Ask me again any time.` });
  });
  registerJob('connect.watch', async ({ token }) => {
    const link = one<Link>('SELECT * FROM connect_links WHERE token = ?', token);
    if (!link || link.status !== 'opened') return;
    forgetConnections(link.user_id);
    const connected = await activeConnections(link.user_id, true).catch(() => []);
    if (connected.some((c) => c.toolkit === link.toolkit)) {
      run("UPDATE connect_links SET status = 'connected', connected_at = ? WHERE token = ?", now(), token);
      await messageUser(link.user_id, `Agent-O-Phone: ${appName(link.toolkit)} is connected.`, { subject: `${appName(link.toolkit)} connected` }).catch(() => {});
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
      return reply.code(410).type('text/html').send(page('This link has expired', 'Ask Agent-O-Phone for a new one, or connect the app from your dashboard.'));
    }
    const url = await open(link);
    return url ? reply.redirect(url) : reply.code(502).type('text/html').send(page('Sign-in is unavailable', 'Please try again in a minute.'));
  });
}
