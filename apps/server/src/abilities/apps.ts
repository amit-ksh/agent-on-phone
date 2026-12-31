import { taskEvent } from '../agent/tasks.ts';
import { fileKind, MAX_FILE_BYTES, readFileText } from '../agent/files.ts';
import { ApiError } from '../core/errors.ts';
import { getFile, saveFile } from '../files/store.ts';
import { APP_CATALOGUE, apps as provider, appName } from '../integrations/apps.ts';
import { appNames, chooseApp } from '../integrations/choose.ts';
import { offerConnect } from '../integrations/connect.ts';
import { findTools, useApp } from '../integrations/use.ts';
import { emailProblem } from './email.ts';
import { fail, type Ability, type Job } from './types.ts';

/** 'Google Drive: find file' for the steps shown in the dashboard. */
const toolLabel = (tool: string) => { const [kit = '', ...rest] = tool.split('_'); return `${appName(kit.toLowerCase())}: ${rest.filter((w) => !/^(A|AN|THE|V\d+)$/.test(w)).join(' ').toLowerCase()}`; };

/** The first download link in a tool's result. */
function downloadIn(v: unknown): { url: string; mime?: string } | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.s3url === 'string') return { url: o.s3url, mime: typeof o.mimetype === 'string' ? o.mimetype : undefined };
  for (const x of Object.values(o)) { const hit = downloadIn(x); if (hit) return hit; }
  return null;
}

async function saveDriveFile(userId: string, taskId: string, fileId: string, name: string) {
  const r = await useApp({ userId, taskId, tool: 'GOOGLEDRIVE_DOWNLOAD_FILE', arguments: { fileId }, summary: `Read ${name} from Google Drive` });
  if (r.status !== 'done') return { error: 'Reading Drive needs the user\'s yes with their settings. Ask them to send the file on WhatsApp.' };
  const link = downloadIn(r.result);
  if (!link) return { error: 'That file could not be downloaded.' };
  const res = await fetch(link.url, { signal: AbortSignal.timeout(30_000) });
  const bytes = new Uint8Array(await res.arrayBuffer());
  const kind = fileKind(name, link.mime ?? res.headers.get('content-type') ?? '');
  if (!res.ok || !kind || !bytes.byteLength || bytes.byteLength > MAX_FILE_BYTES) return { error: 'That kind or size of file cannot be used (PDF, Office, text or photo, up to 5 MB).' };
  const text = await readFileText(bytes, kind.name, kind.mime).then((f) => f?.text ?? '', () => '');
  const f = saveFile({ userId, name: kind.name, mime: kind.mime, bytes, text, source: 'googledrive' });
  return { file_id: f.id, name: f.name, starts_with: f.text.slice(0, 300) };
}

/** Reading someone's mail in the background is only for jobs that are about email, or if they turned it on. */
const READS_MAIL = /^(GMAIL|OUTLOOK)_(?!.*(CALENDAR|EVENT))(FETCH|GET|LIST|SEARCH|READ|QUERY)/;
const ABOUT_MAIL = /\b(e-?mails?|inbox|gmail|outlook|mail)\b/i;
const mayReadMail = (j: Job) => !j.goal || j.rules.read_email || ABOUT_MAIL.test(j.goal.request);

/** The user's connected apps (Composio) and their files. */
export const apps: Ability[] = [
  {
    available: (j) => j.connected.length > 0,
    tool: { name: 'find_app_tools', description: 'Find tools in the user\'s connected apps (Gmail, Calendar, GitHub, Slack, ...). Returns tool names, required arguments and descriptions.', parameters: { type: 'object', properties: { toolkit: { type: 'string', enum: APP_CATALOGUE.map((a) => a.toolkit), description: 'The app the task is about, e.g. googlecalendar for events.' }, query: { type: 'string', description: 'What you want to do, e.g. "create issue".' } }, required: ['toolkit', 'query'] } },
    async run(a, j) {
      const wants = String(a.toolkit ?? '').toLowerCase();
      if (wants && !j.connected.includes(wants)) return fail(`${wants} isn't connected. Call connect_app if the task needs it.`);
      if (++j.searches > 6) return fail('You have searched enough. Use a tool you found, call connect_app if the app is not connected, or finish and say what you could not do.');
      const kits = wants ? [wants] : j.connected;
      taskEvent(j.task.id, 'tool', `Checking how to ${String(a.query).toLowerCase()}${kits.length === 1 ? ` in ${appName(kits[0]!)}` : ''}`);
      return { data: await findTools(kits, a.query) };
    },
  },
  {
    acts: true,
    available: (j) => j.connected.length > 0,
    tool: { name: 'use_app', description: 'Run a tool from a connected app. Read-only tools (list, get, search) run now and return data. Anything that sends, creates, changes or deletes needs the user\'s approval first, and your work pauses until they decide.', parameters: { type: 'object', properties: { tool: { type: 'string', description: 'Exact tool name from find_app_tools, e.g. GITHUB_CREATE_AN_ISSUE.' }, arguments: { type: 'object' }, summary: { type: 'string', description: 'One plain sentence for the user, e.g. "Open a GitHub issue about the login bug in acme/web."' } }, required: ['tool', 'arguments', 'summary'] } },
    async run(a, j) {
      const tool = String(a.tool), args = a.arguments ?? {};
      // Attachments only go through propose_email, where the user is told about them.
      if (args.attachment || args.attachments) return fail('Use propose_email with `attach` to send files.');
      if (READS_MAIL.test(tool) && !mayReadMail(j)) return fail("This job may not read the user's email: they haven't turned that on in Safety & settings, under Rules. Go on without it.");
      const wrong = emailProblem(args, j.seen.join(' '), /SEND|REPLY|FORWARD|DRAFT|INVITE|CREATE_EVENT/.test(tool));
      if (wrong) return fail(wrong);
      const r = await useApp({ userId: j.user.id, taskId: j.task.id, tool, arguments: args, summary: String(a.summary ?? tool), deferAsk: !!j.goal, expires_in: j.goal ? 20 * 3600 : undefined });
      if (r.status === 'pending_approval') return { asked: { id: r.approval_id }, note: `Prepared ${toolLabel(tool)}` };
      taskEvent(j.task.id, 'tool', `Used ${toolLabel(tool)}`);
      return { data: r.result };
    },
  },
  {
    available: (j) => !j.goal && provider().configured,
    tool: { name: 'connect_app', description: 'The task needs an app that isn\'t connected: sends the user a sign-in link. Your work continues when they have signed in. If they didn\'t name an app, the server picks the free one they most likely have, or tells you what to use instead.', parameters: { type: 'object', properties: { app: { type: 'string', description: 'The app id from the list, e.g. googlecalendar' }, named: { type: 'boolean', description: 'true only if the user asked for this very app by name, in any language' } }, required: ['app'] } },
    async run(a, j) {
      const app = String(a.app ?? '').toLowerCase().replace(/[^a-z0-9_]/g, '');
      if (j.connected.includes(app)) return fail(`${appName(app)} is already connected. Use find_app_tools.`);
      if (!APP_CATALOGUE.some((x) => x.toolkit === app)) return fail(`Unknown app. Choose from: ${APP_CATALOGUE.map((x) => x.toolkit).join(', ')}`);
      const { use, own, ask = [app] } = chooseApp(j.user, app, { connected: j.connected, said: j.task.prompt.split('\n\n[Attached ')[0], exact: a.named === true });
      if (use) return fail(`${appName(use)} is connected and does this too: use it (find_app_tools with "${use}"). Don't ask the user for another app.`);
      if (own) return fail(`The user didn't ask for ${appName(app)}. You keep lists, notes, dates and reminders yourself: use remember and recall. If they need a document or a table, ask for googledocs or googlesheets.`);
      await offerConnect(j.user.id, ask, j.task.id);
      throw new ApiError(409, 'app_not_connected', `connect ${appNames(ask)}`);
    },
  },
  {
    available: (j) => j.connected.includes('googledrive'),
    tool: { name: 'get_drive_file', description: 'Copy a file from the user\'s Google Drive into their Agent-O-Phone files, so it can be read, attached or used in a form. Find its id first with GOOGLEDRIVE_FIND_FILE.', parameters: { type: 'object', properties: { drive_file_id: { type: 'string' }, name: { type: 'string' } }, required: ['drive_file_id', 'name'] } },
    async run(a, j) { taskEvent(j.task.id, 'tool', `Getting ${a.name} from Google Drive`); return { data: await saveDriveFile(j.user.id, j.task.id, String(a.drive_file_id), String(a.name)) }; },
  },
  {
    tool: { name: 'read_file', description: 'Read one of the user\'s files.', parameters: { type: 'object', properties: { file_id: { type: 'string' } }, required: ['file_id'] } },
    async run(a, j) {
      const f = getFile(j.user.id, String(a.file_id));
      if (!f) return fail('There is no file with that id.');
      taskEvent(j.task.id, 'tool', `Reading ${f.name}`);
      return { data: { name: f.name, text: f.text.slice(0, 9000) || 'This file has no readable text.' } };
    },
  },
];
