import { DEFAULT_ASSISTANT_NAME, type Action, type Attachment } from '@pah/core';
import { describeCheckIn, wordsOf } from '../core/checkin.ts';
import { clock, isDay, sayDay } from '../core/clock.ts';
import { money as priced } from '../core/rules.ts';
import { appName } from '../integrations/apps.ts';

/**
 * Spoken text is built from structured fields, not from scraped or agent-written prose,
 * so a malicious page or email cannot put words in the assistant's mouth. Summaries are written in orchestrator/summary.ts.
 */
export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s);
const cash = (cents: number, cur: string) => `${(cents / 100).toFixed(2)} ${cur.toUpperCase()}`;

/** ' with resume.pdf attached': files are always mentioned, they leave the user's hands. */
export const attached = (files?: Attachment[]) => (files?.length ? ` with ${files.map((f) => clip(f.name, 60)).join(' and ')} attached` : '');

export function describeAction(action: Action): string {
  switch (action.type) {
    case 'send_email':
      return `send an email to ${action.payload.to.join(' and ')}${action.payload.cc?.length ? `, copying ${action.payload.cc.join(' and ')},` : ''} with the subject "${clip(action.payload.subject, 80)}"${attached(action.payload.attachments)}`;
    case 'submit_form': return `send the "${clip(action.payload.title, 60)}" form on ${action.payload.site}${attached(action.payload.fields.flatMap((f) => (f.file ? [f.file] : [])))}`;
    case 'phone_call': return `phone ${clip(action.payload.name, 60)} at ${action.payload.to}`;
    case 'check_in_calls': return describeCheckIn(action.payload);
    case 'order': {
      const { items } = action.payload, n = items.reduce((x, i) => x + i.qty, 0);
      const what = items.slice(0, 3).map((i) => `${i.qty > 1 ? `${i.qty} ` : ''}${clip(i.name, 40)}`).join(', ');
      return `order ${what}${items.length > 3 ? ` and ${items.length - 3} more (${n} items in all)` : ''} from ${clip(action.payload.store_name, 40)} for ${priced(action.payload.total_cents, action.payload.currency)}, ${clip(action.payload.pay_with, 40)}, to ${clip(action.payload.address, 80)}`;
    }
    case 'payment':
      return `pay ${cash(action.payload.amount_cents, action.payload.currency)} to ${clip(action.payload.payee, 60)}`;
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
/** "2026-12-28T15:00:00" is read as "Mon 28 Dec 2026 at 3:00 PM". Apps write the time as it is for the user, or as UTC with a Z. */
const inWords = (s: string) => { const [, day = '', time, zone] = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::[\d.]+)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(s) ?? []; return isDay(day) ? `${sayDay(day)}${time ? ` at ${clock(time)}${zone === 'Z' ? ' UTC' : ''}` : ''}` : s; };
const timeOf = (a: Args) => str(a.start_datetime ?? a.start_time ?? a.start_date ?? a.due_string ?? a.due_date ?? a.due_datetime, 40);
const when = (a: Args) => inWords(timeOf(a));
const onDay = (a: Args) => (timeOf(a) ? ` ${when(a) === timeOf(a) ? 'at' : 'on'} ${when(a)}` : '');

/** Spoken templates for the most common tools. Every value is clipped; free text is never read in full here. */
const TOOL_TEMPLATES: Record<string, (a: Args) => string> = {
  GMAIL_SEND_EMAIL: (a) => `send an email from your Gmail to ${str(a.recipient_email)} with the subject "${str(a.subject, 80)}"${a.attachment ? ' with a file attached' : ''}`,
  GMAIL_REPLY_TO_THREAD: (a) => `reply from your Gmail to ${str(a.recipient_email) || 'an email thread'}`,
  GMAIL_CREATE_EMAIL_DRAFT: (a) => `save a Gmail draft to ${str(a.recipient_email)} with the subject "${str(a.subject, 80)}"`,
  GMAIL_MOVE_TO_TRASH: () => 'move an email in your Gmail to the trash',
  OUTLOOK_SEND_EMAIL: (a) => `send an email from your Outlook to ${str(a.to)} with the subject "${str(a.subject, 80)}"${a.attachment ? ' with a file attached' : ''}`,
  SLACK_SEND_MESSAGE: (a) => `post a Slack message in ${str(a.channel, 40)}`,
  SLACK_CHAT_POST_MESSAGE: (a) => `post a Slack message in ${str(a.channel, 40)}`,
  DISCORDBOT_CREATE_MESSAGE: () => 'post a message in a Discord channel',
  GOOGLECALENDAR_CREATE_EVENT: (a) => `add "${str(a.summary, 60) || 'an event'}" to your Google Calendar${onDay(a)}${a.attendees ? ` and invite ${str(a.attendees)}` : ''}`,
  GOOGLECALENDAR_UPDATE_EVENT: (a) => `change a Google Calendar event${when(a) ? ` to ${when(a)}` : ''}`,
  GOOGLECALENDAR_DELETE_EVENT: () => 'delete an event from your Google Calendar',
  ZOOM_CREATE_A_MEETING: (a) => `create a Zoom meeting "${str(a.topic, 60)}"${onDay(a)}`,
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
  STRIPE_CREATE_REFUND: (a) => `refund ${a.amount ? cash(Number(a.amount), 'usd') : 'a full payment'} in Stripe`,
  STRIPE_CREATE_PAYMENT_INTENT: (a) => `create a Stripe payment of ${cash(Number(a.amount ?? 0), String(a.currency ?? 'usd'))}`,
  VERCEL_CREATE_NEW_DEPLOYMENT: (a) => `deploy ${str(a.name, 40)} on Vercel${a.target ? ` to ${str(a.target, 20)}` : ''}`,
};

export const hasTemplate = (tool: string) => Object.hasOwn(TOOL_TEMPLATES, tool);

/** Template if we have one, otherwise "use GitHub to create an issue comment". */
export function describeTool(toolkit: string, tool: string, args: Args): string {
  const t = TOOL_TEMPLATES[tool];
  if (t) return t(args).replace(/\s+/g, ' ').trim();
  const verb = tool.split('_').slice(1).filter((w) => !['A', 'AN', 'THE'].includes(w) && !/^V\d+$/.test(w)).join(' ').toLowerCase();
  return `use ${appName(toolkit)} to ${verb}`;
}

/** 'send an email to sam@acme.com', without the subject: for when a summary follows. */
export const emailTo = (p: { to: string[]; cc?: string[]; attachments?: Attachment[] }) => `send an email to ${p.to.join(' and ')}${p.cc?.length ? `, copying ${p.cc.join(' and ')}` : ''}${attached(p.attachments)}`;

/** The free text an action would send (an email body, a chat message, an issue), or nothing for other actions. */
export function messageText(action: Action): string | undefined {
  if (action.type === 'submit_form') return action.payload.fields.filter((f) => !f.file).map((f) => `${f.label}: ${f.value}`).join('; ').replace(/\s+/g, ' ') || undefined;
  if (action.type === 'phone_call') return `${action.payload.goal}${action.payload.may_share.length ? `${/[.!?]\s*$/.test(action.payload.goal) ? '' : '.'} I may tell them: ${action.payload.may_share.join('; ')}.` : ''}`;
  if (action.type === 'check_in_calls') return wordsOf(action.payload);
  const args: Args = action.payload;
  const v = action.type === 'send_email' ? action.payload.body
    : action.type === 'tool_call' ? ['body', 'message_body', 'markdown_text', 'text', 'content'].map((k) => (action.payload.arguments as Args)[k]).find((x) => typeof x === 'string')
    : args.body ?? args.text ?? args.command;
  if (typeof v !== 'string') return undefined;
  return v.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[a-z/][^>]*>/gi, ' ').replace(/\s+/g, ' ').trim() || undefined;
}

const READ_CHUNK = 600;

/** The next part of a message for "read it", ending at a sentence where possible. `next` is null at the end. */
export function readAloud(text: string, from = 0): { part: string; next: number | null } {
  const rest = text.slice(from);
  if (rest.length <= READ_CHUNK) return { part: rest, next: null };
  const head = rest.slice(0, READ_CHUNK);
  const stop = Math.max(head.lastIndexOf('. '), head.lastIndexOf('? '), head.lastIndexOf('! '));
  const end = stop > READ_CHUNK / 3 ? stop + 1 : head.lastIndexOf(' ') > 0 ? head.lastIndexOf(' ') : READ_CHUNK;
  return { part: rest.slice(0, end).trim(), next: from + end };
}

/** What the call is about, for the greeting. Says no names or subjects: someone else may have picked up. */
export function callTopic(action: Action): string {
  switch (action.type) {
    case 'send_email': return 'an email that needs your okay';
    case 'order': return 'an order that needs your okay';
    case 'payment': return 'a payment that needs your okay';
    case 'submit_form': return 'a form that needs your okay';
    case 'phone_call': return 'a call I can make for you';
    case 'check_in_calls': return 'regular calls I can make for you';
    case 'tool_call': return `something in ${appName(action.payload.toolkit)} that needs your okay`;
    default: return 'a request that needs your okay';
  }
}

/** Friendly, but "your AI assistant" always stays in: the caller must know it's an AI and who is calling. */
const me = (assistant: string, again = false) => `it's ${assistant}${again ? ' again' : ''}, your AI assistant${assistant === DEFAULT_ASSISTANT_NAME ? '' : ' from Agent-O-Phone'}`;

export const greeting = {
  intake: (name: string, assistant: string) => `Hi ${name}, ${me(assistant)}! What can I do for you?`,
  /** They were just writing with each other. Says nothing about what: someone else may have picked up. */
  carryOn: (name: string, assistant: string) => `Hi ${name}, ${me(assistant, true)}! I've got our messages here, so we can just carry on. What's on your mind?`,
  /** They ring back after a call they missed. */
  returned: (name: string, assistant: string) => `Hi ${name}, ${me(assistant)}. Thanks for calling back! Something needs your yes, and I can only take that on a call I make. Shall I hang up and ring you right back?`,
  approval: (name: string, assistant: string, topic: string) => `Hi ${name}, ${me(assistant)}. I'm ringing about ${topic}. Have you got half a minute?`,
  test: (name: string, assistant: string) => `Hi ${name}, ${me(assistant)}. This is just a test call to see that we can hear each other. Say approve, or press 1.`,
  report: (name: string, assistant: string, topic: string) => `Hi ${name}, ${me(assistant)}. I've got news about ${topic}. Is now a good time?`,
  review: (name: string, assistant: string, n: number) => `Hi ${name}, ${me(assistant)}. I've got ${n === 1 ? 'one thing that needs' : `${n} things that need`} your yes. Is now a good time?`,
  stranger: "Hi, it's Agent-O-Phone, the AI assistant. Sorry, I can't take new people from this number right now. Goodbye!",
  voicemail: "Hi, it's Agent-O-Phone, the AI assistant. I've got an update for you, so have a look at your messages when you can. Goodbye!",
};
