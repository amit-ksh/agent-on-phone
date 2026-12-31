/**
 * Which app to ask someone to connect. Nobody should have to collect accounts, or pay for one, to use Agent-O-Phone. In order:
 * what Agent-O-Phone does itself (lists, notes, reminders), an app that is already connected and does the same job, the app they
 * named, and else a free one they most likely have. If that can't be told, they get both and tap the one they use.
 */
import type { User } from '../core/users.ts';
import { all } from '../db/index.ts';
import { APP_CATALOGUE, appName } from './apps.ts';

/** One of these is enough: connected apps that do the same job as the one asked for. */
const INSTEAD: Record<string, string[]> = {
  gmail: ['outlook'], outlook: ['gmail'], googlecalendar: ['outlook'], // an Outlook account has a calendar too
  googledocs: ['notion'], googlesheets: ['notion'],
  linear: ['jira', 'github'], jira: ['linear', 'github'],
};
/** A video call or a booking only needs a calendar: its events come with a meeting link. */
const NEEDS_ONLY: Record<string, string> = { zoom: 'googlecalendar', calendly: 'googlecalendar' };
/** Agent-O-Phone keeps these itself, so an app is only for someone who says they use it. */
const BUILT_IN = ['todoist', 'trello', 'notion'];
const ABOUT_TIME = /\b(calendar|meeting|event|appointment|schedule|free (slot|time)|busy)\b/i;

/** What each is for, as said in the message with the link. All of these are free. */
const FOR: Record<string, string> = {
  gmail: 'take care of your email', outlook: 'take care of your email and calendar', googlecalendar: 'see your calendar and add to it', googledrive: 'find your files',
  googledocs: 'write documents for you', googlesheets: 'keep a table for you',
};
export const whatFor = (app: string) => FOR[app];

const WORDS: Record<string, RegExp> = {
  gmail: /\bg-?mail\b|\bgoogle mail\b/i, outlook: /\b(outlook|hotmail|(office|microsoft) ?365)\b/i, googlecalendar: /\b(google calend[ae]r|gcal)\b/i, googledrive: /\b(google drive|gdrive|my drive)\b/i,
  googledocs: /\bgoogle docs?\b/i, googlesheets: /\bgoogle (spread)?sheets?\b/i, discordbot: /\bdiscord\b/i,
};
export const isNamed = (app: string, text: string) => (WORDS[app] ?? new RegExp(`\\b${app}\\b`, 'i')).test(text);
export const appsNamed = (text: string) => APP_CATALOGUE.filter((a) => isNamed(a.toolkit, text)).map((a) => a.toolkit);

const isGoogle = (app: string) => app === 'gmail' || app.startsWith('google');
/** Whose account they most likely have, from what they connected, their address, or what they told Agent-O-Phone. */
function accountOf(user: User, connected: string[]): 'google' | 'microsoft' | undefined {
  const pick = (google: boolean, microsoft: boolean) => (google === microsoft ? undefined : google ? 'google' as const : 'microsoft' as const);
  const domain = user.email?.split('@')[1]?.toLowerCase() ?? '';
  const told = () => all<{ t: string }>("SELECT name || ' ' || details_json t FROM records WHERE user_id = ? AND status = 'active' AND kind = 'fact'", user.id).map((r) => r.t).join(' ');
  return pick(connected.some(isGoogle), connected.includes('outlook')) ?? pick(/^(gmail|googlemail)\.com$/.test(domain), /^(outlook|hotmail|live|msn)\.\w/.test(domain)) ?? ((t) => pick(isNamed('gmail', t), isNamed('outlook', t)))(told());
}

export interface Choice { /** Connected already, and does the job. */ use?: string; /** No app needed. */ own?: boolean; /** Ask for one of these: the first is the best guess. */ ask?: string[] }

/** `said`: the user's own words. `exact`: only this app will do. */
export function chooseApp(user: User, app: string, o: { connected: string[]; said?: string; exact?: boolean }): Choice {
  const { connected, said = '' } = o;
  if (connected.includes(app)) return { use: app };
  if (o.exact || isNamed(app, said)) return { ask: [app] };
  // "Outlook" can mean mail or the calendar: what counts is the job, not the app the AI happened to pick.
  const need = NEEDS_ONLY[app] ?? (app === 'outlook' ? (ABOUT_TIME.test(said) ? 'googlecalendar' : 'gmail') : app);
  const has = [need, ...(INSTEAD[need] ?? [])].find((a) => connected.includes(a));
  if (has) return { use: has };
  if (BUILT_IN.includes(app)) return { own: true };
  if (need !== 'gmail' && need !== 'googlecalendar') return { ask: [need] };
  const account = accountOf(user, connected);
  return { ask: account === 'google' ? [need] : account === 'microsoft' ? ['outlook'] : [need, 'outlook'] };
}

/** "Gmail or Outlook" */
export const appNames = (apps: string[]) => apps.map(appName).join(' or ');

/** The other app that would do as well, for "Use Outlook instead? Just tell me." */
export const otherFor = (app: string) => (app === 'gmail' || app === 'googlecalendar' ? 'outlook' : app === 'outlook' ? 'gmail' : undefined);

/** At most two worth connecting, for the dashboard. Nothing once email and calendar work: more is never needed to use Agent-O-Phone. */
export function suggestApps(user: User, connected: string[]): { toolkit: string; why: string }[] {
  const mail = chooseApp(user, 'gmail', { connected }).ask, calendar = chooseApp(user, 'googlecalendar', { connected }).ask;
  if (mail && mail.length > 1) return mail.map((toolkit) => ({ toolkit, why: `If you use ${appName(toolkit)}. Free` }));
  const both = [...new Set([...(mail ?? []), ...(calendar ?? [])])];
  return both.slice(0, 2).map((toolkit) => ({ toolkit, why: toolkit === 'outlook' ? 'Email and calendar in one sign-in. Free' : toolkit === 'gmail' ? 'Find and write emails. Free' : 'See your day and add to it. Free' }));
}
