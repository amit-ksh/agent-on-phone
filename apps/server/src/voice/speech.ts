import type { Action } from '@pah/core';
import { channelName } from '../notify/index.ts';
import type { ApprovalRow } from '../approvals/engine.ts';
import { appName } from '../integrations/apps.ts';

/**
 * Spoken text is built from structured fields, not from scraped or agent-written prose,
 * so a malicious page or email cannot put words in the assistant's mouth.
 */
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s);
const money = (cents: number, cur: string) => `${(cents / 100).toFixed(2)} ${cur.toUpperCase()}`;

export function describeAction(action: Action): string {
  switch (action.type) {
    case 'send_email':
      return `send an email to ${action.payload.to.join(' and ')} with the subject "${clip(action.payload.subject, 80)}"`;
    case 'payment':
      return `pay ${money(action.payload.amount_cents, action.payload.currency)} to ${clip(action.payload.payee, 60)}`;
    case 'delete_data': return 'delete data';
    case 'account_change': return 'change an account setting';
    case 'booking': return 'make a booking';
    case 'post_message': return 'post a message';
    case 'report': return 'share a report';
    case 'custom': return 'run a custom action';
    case 'tool_call': return describeTool(action.payload.toolkit, action.payload.tool, action.payload.arguments);
  }
}

type Args = Record<string, unknown>;
const str = (v: unknown, n = 60) => (typeof v === 'string' || typeof v === 'number' ? clip(String(v), n) : Array.isArray(v) ? clip(v.map(String).join(' and '), n) : '');
const repo = (a: Args) => (a.owner && a.repo ? `${str(a.owner, 30)}/${str(a.repo, 40)}` : str(a.repo));
const when = (a: Args) => str(a.start_datetime ?? a.start_time ?? a.start_date ?? a.due_string ?? a.due_date ?? a.due_datetime, 40);

/** Spoken templates for the most common tools. Every value is clipped; free text is never read in full here. */
const TOOL_TEMPLATES: Record<string, (a: Args) => string> = {
  GMAIL_SEND_EMAIL: (a) => `send an email from your Gmail to ${str(a.recipient_email)} with the subject "${str(a.subject, 80)}"`,
  GMAIL_REPLY_TO_THREAD: (a) => `reply from your Gmail to ${str(a.recipient_email) || 'an email thread'}`,
  GMAIL_CREATE_EMAIL_DRAFT: (a) => `save a Gmail draft to ${str(a.recipient_email)} with the subject "${str(a.subject, 80)}"`,
  GMAIL_MOVE_TO_TRASH: () => 'move an email in your Gmail to the trash',
  OUTLOOK_SEND_EMAIL: (a) => `send an email from your Outlook to ${str(a.to)} with the subject "${str(a.subject, 80)}"`,
  SLACK_SEND_MESSAGE: (a) => `post a Slack message in ${str(a.channel, 40)}`,
  SLACK_CHAT_POST_MESSAGE: (a) => `post a Slack message in ${str(a.channel, 40)}`,
  DISCORDBOT_CREATE_MESSAGE: () => 'post a message in a Discord channel',
  GOOGLECALENDAR_CREATE_EVENT: (a) => `add "${str(a.summary, 60) || 'an event'}" to your Google Calendar${when(a) ? ` at ${when(a)}` : ''}${a.attendees ? ` and invite ${str(a.attendees)}` : ''}`,
  GOOGLECALENDAR_UPDATE_EVENT: (a) => `change a Google Calendar event${when(a) ? ` to ${when(a)}` : ''}`,
  GOOGLECALENDAR_DELETE_EVENT: () => 'delete an event from your Google Calendar',
  ZOOM_CREATE_A_MEETING: (a) => `create a Zoom meeting "${str(a.topic, 60)}"${when(a) ? ` at ${when(a)}` : ''}`,
  GITHUB_CREATE_AN_ISSUE: (a) => `open a GitHub issue in ${repo(a)} titled "${str(a.title, 80)}"`,
  GITHUB_CREATE_AN_ISSUE_COMMENT: (a) => `comment on issue ${str(a.issue_number)} in ${repo(a)}`,
  GITHUB_CREATE_A_PULL_REQUEST: (a) => `open a pull request in ${repo(a)} from ${str(a.head, 40)} into ${str(a.base, 40)}`,
  GITHUB_MERGE_A_PULL_REQUEST: (a) => `merge pull request ${str(a.pull_number)} in ${repo(a)}`,
  GITHUB_CREATE_A_RELEASE: (a) => `publish release ${str(a.tag_name, 30)} of ${repo(a)}`,
  GITHUB_DELETE_A_REPOSITORY: (a) => `permanently delete the GitHub repository ${repo(a)}`,
  LINEAR_CREATE_LINEAR_ISSUE: (a) => `create a Linear issue titled "${str(a.title, 80)}"`,
  JIRA_CREATE_ISSUE: (a) => `create a Jira ${str(a.issue_type, 20) || 'issue'} in ${str(a.project_key, 20)}: "${str(a.summary, 80)}"`,
  NOTION_CREATE_NOTION_PAGE: (a) => `create a Notion page titled "${str(a.title, 80)}"`,
  NOTION_ADD_PAGE_CONTENT: () => 'add content to a Notion page',
  GOOGLESHEETS_BATCH_UPDATE: (a) => `update the sheet "${str(a.sheet_name, 40)}" in a Google spreadsheet`,
  GOOGLEDRIVE_DELETE_FILE: () => 'delete a file from your Google Drive',
  TODOIST_CREATE_TASK: (a) => `add the Todoist task "${str(a.content, 80)}"${when(a) ? ` due ${when(a)}` : ''}`,
  TRELLO_ADD_CARDS: (a) => `add the Trello card "${str(a.name, 80)}"`,
  STRIPE_CREATE_REFUND: (a) => `refund ${a.amount ? money(Number(a.amount), 'usd') : 'a full payment'} in Stripe`,
  STRIPE_CREATE_PAYMENT_INTENT: (a) => `create a Stripe payment of ${money(Number(a.amount ?? 0), String(a.currency ?? 'usd'))}`,
  VERCEL_CREATE_NEW_DEPLOYMENT: (a) => `deploy ${str(a.name, 40)} on Vercel${a.target ? ` to ${str(a.target, 20)}` : ''}`,
};

/** Template if we have one, otherwise "use GitHub to create an issue comment". */
export function describeTool(toolkit: string, tool: string, args: Args): string {
  const t = TOOL_TEMPLATES[tool];
  if (t) return t(args).replace(/\s+/g, ' ').trim();
  const verb = tool.split('_').slice(1).filter((w) => !['A', 'AN', 'THE'].includes(w)).join(' ').toLowerCase();
  return `use ${appName(toolkit)} to ${verb}`;
}

/** Key fields for "details", in a stable order, each clipped. Free-text bodies are read last and shortened. */
function toolDetails(args: Args): string {
  const order = ['recipient_email', 'to', 'channel', 'owner', 'repo', 'title', 'subject', 'summary', 'name', 'topic', 'start_datetime', 'start_time', 'due_string', 'amount', 'currency', 'body', 'message_body', 'markdown_text', 'text', 'content', 'description'];
  const keys = [...order.filter((k) => k in args), ...Object.keys(args).filter((k) => !order.includes(k))].slice(0, 6);
  const parts = keys.map((k) => `${k.replace(/_/g, ' ')}: ${str(args[k], /body|text|content|description/.test(k) ? 200 : 60) || 'set'}`);
  return parts.length ? `The details are. ${parts.join('. ')}.` : 'There are no more details for this action.';
}

export function actionDetails(action: Action): string {
  if (action.type === 'send_email') return `The email says: ${clip(action.payload.body.replace(/\s+/g, ' '), 320)}`;
  if (action.type === 'payment') return `The payment reference is ${action.payload.reference ?? 'not set'}.`;
  if (action.type === 'tool_call') return toolDetails(action.payload.arguments);
  return 'There are no more details for this action.';
}

export function spokenSummary(a: ApprovalRow, action: Action, agentName?: string): string {
  const who = agentName ? `${agentName} wants to` : 'I would like to';
  const high = a.tier === 'high' ? ` This is a high-risk action, so I will also send a code to your ${channelName()}.` : '';
  return `${who} ${describeAction(action)}. ${clip(a.summary, 160)}.${high} Say approve, edit or cancel, or press 1, 2 or 3. You can also ask for details.`;
}

export const greeting = {
  intake: (name: string) => `Hi ${name}, this is your AI assistant from kerr. What do you need?`,
  approval: (name: string, topic: string) => `Hi ${name}, this is your AI assistant from kerr, calling about ${topic}. Is now okay for thirty seconds?`,
  test: (name: string) => `Hi ${name}, this is your AI assistant from kerr. This is a test call. Say approve, or press 1.`,
  report: (name: string, topic: string) => `Hi ${name}, this is your AI assistant from kerr with an update on ${topic}. Is now a good time?`,
  review: (name: string, n: number) => `Hi ${name}, it's kerr. I have ${n} ${n === 1 ? 'item' : 'items'} from your goals ready for your yes. Is now a good time?`,
  stranger: 'Hi, this is an AI assistant from kerr. This line only takes tasks from verified numbers. Please sign up on the website to get started. Goodbye.',
  voicemail: 'Hi, this is an AI assistant from kerr with an update for you. Please check your messages. Goodbye.',
};
