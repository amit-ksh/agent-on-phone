/**
 * The stage for scripts/simulate: the real server on this computer, with everything outside it played by stand-ins.
 *
 * A phone call with Twilio is signed web requests plus one WebSocket that carries text, so a whole call can be acted out
 * without a phone. Nothing here reaches a real person or account: no key from .env is loaded except the AI model's, the
 * database is a new file in a temporary folder, and connections to anywhere but this computer and the AI are refused.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, readdirSync, statSync } from 'node:fs';
import net from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { Webhook } from 'svix';

/* ── Sealing ────────────────────────────────────────────── */

const envFile = process.env.ENV_FILE ?? fileURLToPath(new URL('../../../../.env', import.meta.url));
const real = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
const AI = /^(LLM_|ANTHROPIC_|OPENAI_|GROQ_)/;
export const home = mkdtempSync(join(tmpdir(), 'agent-o-phone-simulate-'));
// Windows can't remove a database that is still open, so earlier runs are cleared away by later ones.
for (const old of readdirSync(tmpdir())) if (old.startsWith('agent-o-phone-simulate-')) try { if (Date.now() - statSync(join(tmpdir(), old)).mtimeMs > 3600_000) rmSync(join(tmpdir(), old), { recursive: true, force: true }); } catch { /* still in use, or another run was faster */ }
export const PORT = Number(process.env.SIMULATE_PORT ?? 8791);
export const BASE = `http://localhost:${PORT}`;
const PUBLIC = 'https://agent-o-phone.invalid';
const TOKEN = 'simulated-twilio-token', MAIL_SECRET = `whsec_${Buffer.from('simulated-mail-secret-000').toString('base64')}`;
const secret = () => randomBytes(32).toString('hex');
for (const [k, v] of Object.entries(real)) if (AI.test(k)) process.env[k] ??= v; else delete process.env[k];
process.loadEnvFile = () => {}; // src/config.ts would load the rest
Object.assign(process.env, {
  NODE_ENV: 'production', PORT: String(PORT), PUBLIC_BASE_URL: PUBLIC, WEB_ORIGIN: BASE, DATABASE_URL: `file:${join(home, 'agent-o-phone.db')}`, BACKUP_DIR: join(home, 'backups'),
  TWILIO_ACCOUNT_SID: 'ACsimulated', TWILIO_AUTH_TOKEN: TOKEN, TWILIO_PHONE_NUMBER: '+14155550199', TWILIO_WHATSAPP_FROM: '+14155550199', MESSAGE_CHANNEL: 'whatsapp',
  TWILIO_TEMPLATE_ASK: 'HXask', TWILIO_TEMPLATE_UPDATE: 'HXupdate', TWILIO_TEMPLATE_CODE: 'HXcode',
  AGENTMAIL_API_KEY: 'simulated', AGENTMAIL_OUTBOUND_INBOX_ID: 'agent-o-phone@mail.invalid', AGENTMAIL_WEBHOOK_SECRET: MAIL_SECRET, COMPOSIO_API_KEY: '', STT_API_KEY: '', PADDLE_API_KEY: 'simulated', PADDLE_CLIENT_TOKEN: 'simulated', TREG_TOKEN: '', CONTEXT_DEV_API_KEY: '',
  OWNER_PHONE_NUMBER: '+14155550100', OWNER_EMAIL: 'owner@mail.invalid', OWNER_NAME: 'Owner', DASHBOARD_TOKEN: '', BACKUP_S3_URL: '', BACKUP_S3_KEY: '', BACKUP_S3_SECRET: '', BACKUP_PASSWORD: '',
  API_KEY_PEPPER: secret(), WEBHOOK_SIGNING_SECRET: secret(), JWT_SIGNING_KEY: '', ENCRYPTION_KEY: '', SHOPPING: 'off',
  USER_DAILY_CALLS: '100', USER_DAILY_TASKS: '200',
});
/** Where the AI is; every other address outside this computer is refused, whatever tries it. */
const aiHosts = new Set(Object.entries(process.env).filter(([k, v]) => /^LLM_.*BASE_URL$/.test(k) && v).map(([, v]) => new URL(v!).hostname).concat(process.env.LLM_BASE_URL ? [] : ['api.tokenfactory.nebius.com'], Object.keys(real).some((k) => k.startsWith('ANTHROPIC_')) ? ['api.anthropic.com'] : []));
export const refused = new Set<string>();
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  const o = (Array.isArray(args[0]) ? args[0][0] : args[0]) as { host?: string; path?: string } | number | string;
  const host = typeof o === 'object' ? o?.host : typeof args[1] === 'string' ? args[1] : 'localhost';
  if (host && !['localhost', '127.0.0.1', '::1'].includes(host) && !aiHosts.has(host)) {
    refused.add(host);
    process.nextTick(() => this.destroy(new Error(`simulation: no connection to ${host}`)));
    return this;
  }
  return connect.apply(this, args as never);
} as typeof connect;

/* ── The phone network ──────────────────────────────────── */

const twilio = createRequire(import.meta.url)('twilio') as { RequestClient: { prototype: { request: unknown } }; getExpectedTwilioSignature(token: string, url: string, params: object): string };
export const OUR_NUMBER = '+14155550199';
const sid = (p: string) => p + randomBytes(16).toString('hex');
export const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export async function until<T>(what: string, get: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 30_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) { const v = await get(); if (v) return v; }
  throw new Error(`waited ${Math.round(ms / 1000)} s for ${what}`);
}

/** A request the way Twilio sends it: form fields, signed for the public address. */
export async function signed(path: string, params: Record<string, string>, signature?: string): Promise<{ status: number; body: string }> {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': signature ?? twilio.getExpectedTwilioSignature(TOKEN, PUBLIC + path, params) }, body: new URLSearchParams(params) });
  return { status: r.status, body: await r.text() };
}
export const local = (url: string) => url.replace(PUBLIC, BASE);
const pathOf = (url: string) => url.replace(PUBLIC, '');
const unesc = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e]!);
const attr = (xml: string, name: string) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(xml); return m ? unesc(m[1]!) : undefined; };

export interface Text { text: string; via: 'whatsapp' | 'sms'; buttons: { title: string; id: string }[]; template?: string; sid: string; report?: string }
export const twiml: string[] = [];
/** How long people waited for the first word of each answer on a call. */
export const waits: { ms: number; after: string; said: string }[] = [];
const sent = new Map<string, string>();
const phones = new Map<string, Phone>();
export const phoneAt = (n: string) => phones.get(n);

/** One person's (or shop's) phone: it rings, gets messages, and can call and write. */
export class Phone {
  inbox: Text[] = [];
  private ringing: Ring[] = [];
  private read = 0;
  /** Everything said and written, for reading afterwards. */
  story: string[] = [];
  constructor(readonly number: string, readonly owner: string) { phones.set(number, this); }
  rings(r: Ring) { this.ringing.push(r); this.story.push(`☎ ${this.owner}'s phone rings`); }
  gets(t: Text) { this.inbox.push(t); this.story.push(`  ${t.template ? `[template ${t.template}] ` : ''}${t.via === 'sms' ? '(sms) ' : ''}Agent-O-Phone writes: ${t.text.replace(/\n+/g, ' / ')}${t.buttons.length ? `  [${t.buttons.map((b) => b.title).join('] [')}]` : ''}`); }

  /** The next call to this phone. */
  async ring(ms = 30_000): Promise<Ring> { return until(`a call to ${this.owner}`, () => this.ringing.shift(), ms); }
  get missedCalls() { return this.ringing.length; }
  /** The next message that fits, skipping others that came before it. */
  async message(like: RegExp = /./, ms = 25_000): Promise<Text> {
    return until(`a message to ${this.owner} like ${like}`, () => {
      const i = this.inbox.findIndex((m, n) => n >= this.read && like.test(m.text));
      if (i < 0) return null;
      this.read = i + 1;
      return this.inbox[i];
    }, ms).catch((e: Error) => { throw new Error(`${e.message}; got: ${this.inbox.slice(this.read).map((m) => m.text.slice(0, 90)).join(' | ') || 'none'}`); });
  }
  /** Sends Agent-O-Phone a message. An immediate answer (to someone new) comes back in the same request. */
  async writes(text: string, o: { sms?: boolean; button?: { title: string; id: string }; file?: { url: string; type: string }; forwarded?: boolean } = {}) {
    this.story.push(`  ${this.owner} ${o.sms ? 'texts' : 'writes'}: ${o.button ? `[tap ${o.button.title}]` : text}${o.file ? ` (${o.file.type})` : ''}`);
    this.read = this.inbox.length;
    const at = o.sms ? '' : 'whatsapp:';
    const r = await signed('/sms/inbound', { From: at + this.number, To: at + OUR_NUMBER, Body: o.button?.title ?? text, MessageSid: sid('SM'), ProfileName: this.owner, NumMedia: o.file ? '1' : '0',
      ...(o.button ? { ButtonPayload: o.button.id, ButtonText: o.button.title } : {}), ...(o.file ? { MediaUrl0: o.file.url, MediaContentType0: o.file.type } : {}), ...(o.forwarded ? { Forwarded: 'true' } : {}) });
    if (r.status !== 200) throw new Error(`/sms/inbound answered ${r.status}`);
    twiml.push(r.body);
    const answer = /<Message>([\s\S]*?)<\/Message>/.exec(r.body)?.[1];
    if (answer) this.gets({ text: unesc(answer), via: o.sms ? 'sms' : 'whatsapp', buttons: [], sid: sid('SM') });
  }
  /** Calls Agent-O-Phone. `vouched`: the phone network confirms the number (US and Canada). */
  async calls(vouched = false): Promise<Line> {
    this.story.push(`☎ ${this.owner} calls Agent-O-Phone`);
    const callSid = sid('CA');
    const r = await signed('/voice/inbound', { From: this.number, To: OUR_NUMBER, CallSid: callSid, ...(vouched ? { StirVerstat: 'TN-Validation-Passed-A' } : {}) });
    // The number itself is set to report calls as well (scripts/configure-twilio.ts).
    return Line.open(this, r.body, callSid, (s) => void signed('/voice/status', { CallSid: callSid, CallStatus: 'completed', CallDuration: String(s) }));
  }
}

/** A call on its way to a phone. */
export class Ring {
  readonly sid = sid('CA');
  constructor(readonly to: Phone, private url: string, private status?: string) {}
  private report = (CallStatus: string, more: Record<string, string> = {}) => (this.status ? signed(pathOf(this.status), { CallSid: this.sid, CallStatus, ...more }) : undefined);
  /** Picks up. `broken`: the error Twilio gives when the voice can't start. */
  async answer(broken = ''): Promise<Line> {
    await this.report('ringing');
    const r = await signed(pathOf(this.url), { CallSid: this.sid, AnsweredBy: 'human', CallStatus: 'in-progress' });
    void this.report('in-progress');
    if (broken) {
      // Twilio couldn't start the voice Agent-O-Phone asked for, and asks what to do instead.
      this.to.story.push(`  (Twilio couldn't start the voice: ${broken})`);
      r.body = (await signed('/voice/connect-action', { CallSid: this.sid, SessionStatus: 'failed', ErrorCode: broken })).body;
    }
    return Line.open(this.to, r.body, this.sid, (s) => void this.report('completed', { CallDuration: String(s) }));
  }
  async noAnswer(how: 'no-answer' | 'busy' | 'failed' = 'no-answer') { this.to.story.push(`  (${how})`); await this.report('ringing'); await this.report(how); }
  async voicemail(): Promise<string> {
    const r = await signed(pathOf(this.url), { CallSid: this.sid, AnsweredBy: 'machine_start', CallStatus: 'in-progress' });
    twiml.push(r.body);
    const said = unesc(/<Say>([\s\S]*?)<\/Say>/.exec(r.body)?.[1] ?? '');
    this.to.story.push(`  (voicemail records: ${said || 'nothing'})`);
    await this.report('completed', { CallDuration: '9' });
    return said;
  }
}

/** An open call. Twilio turns speech into text and back, so a call is the words. */
export class Line {
  heard: string[] = [];
  keys = '';
  over = false;
  private seen = 0;
  private part = '';
  private asked = 0;
  private started = Date.now();
  private ws?: WebSocket;
  private constructor(readonly phone: Phone, public xml: string, readonly sid: string, private done?: (seconds: number) => void) {}

  static async open(phone: Phone, xml: string, callSid: string, done?: (seconds: number) => void): Promise<Line> {
    const l = new Line(phone, xml, callSid, done);
    await l.take(xml);
    return l;
  }
  /** Follows what Agent-O-Phone's server told Twilio to do with the call. */
  private async take(xml: string): Promise<void> {
    this.xml = xml;
    twiml.push(xml);
    // What comes after a question for a key is only said when no key is pressed.
    for (const m of xml.split('</Gather>')[0]!.matchAll(/<Say>([\s\S]*?)<\/Say>/g)) this.hear(unesc(m[1]!));
    if (/<Gather/.test(xml)) return;
    const relay = /<ConversationRelay[\s\S]*?>/.exec(xml)?.[0];
    if (!relay) return this.close();
    this.hear(attr(relay, 'welcomeGreeting') ?? '');
    const url = attr(relay, 'url')!.replace(PUBLIC.replace('https', 'wss'), BASE.replace('http', 'ws'));
    const ws = this.ws = new WebSocket(url);
    await new Promise<void>((ok, no) => { ws.onopen = () => ok(); ws.onerror = () => no(new Error("the call line didn't open")); });
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as { type: string; token?: string; last?: boolean; digits?: string };
      if (m.type === 'text') {
        // An answer comes in parts, spoken as they arrive; here it is read as one.
        if (this.asked && m.token) { waits.push({ ms: Date.now() - this.asked, after: this.lastSaid, said: m.token }); this.asked = 0; }
        this.part += m.token ?? '';
        this.event('agentSpeaking', 'on');
        if (m.last !== false) { this.spoken(); setTimeout(() => this.event('agentSpeaking', 'off'), 150); }
      }
      if (m.type === 'sendDigits') { this.keys += m.digits; this.phone.story.push(`  Agent-O-Phone presses ${m.digits}`); }
      if (m.type === 'end') { ws.close(); void this.ended(); }
    };
    ws.onclose = () => { if (!this.over && this.ws === ws) void this.ended(); };
    const parameters = Object.fromEntries([...xml.matchAll(/<Parameter name="([^"]*)" value="([^"]*)"\/>/g)].map((m) => [unesc(m[1]!), unesc(m[2]!)]));
    this.send({ type: 'setup', sessionId: sid('VX'), callSid: this.sid, from: this.phone.number, to: OUR_NUMBER, customParameters: parameters });
  }
  private spoken() { const t = this.part.trim(); this.part = ''; this.hear(t); }
  private lastSaid = '';
  private hear(t: string) { if (!t) return; this.heard.push(t); this.phone.story.push(`  Agent-O-Phone: ${t}`); }
  private send(m: object) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); }
  private event(name: string, value: string) { this.send({ type: 'info', name, value }); }
  private async ended() {
    if (this.over) return;
    this.over = true;
    if (this.part) this.spoken();
    this.phone.story.push('  (call ends)');
    const r = await signed('/voice/connect-action', { CallSid: this.sid, SessionStatus: 'completed' }).catch(() => null);
    if (r) twiml.push(r.body);
    this.done?.(Math.round((Date.now() - this.started) / 1000));
  }
  private close() { this.over = true; this.phone.story.push('  (call ends)'); this.done?.(5); }

  /** Waits until Agent-O-Phone has said something that fits. */
  async hears(like: RegExp, ms = 30_000): Promise<string> {
    const from = this.seen;
    return until(`"${like}" on ${this.phone.owner}'s call`, () => {
      const i = this.heard.findIndex((t, n) => n >= from && like.test(t));
      if (i < 0) return null;
      this.seen = i + 1;
      return this.heard[i];
    }, ms).catch((e: Error) => { throw new Error(`${e.message}; heard: ${this.heard.slice(from).join(' | ') || 'nothing'}`); });
  }
  says(text: string) {
    if (this.part) this.spoken();
    this.seen = this.heard.length;
    this.asked = Date.now();
    this.lastSaid = text;
    this.phone.story.push(`  ${this.phone.owner}: ${text}`);
    this.event('clientSpeaking', 'on');
    this.send({ type: 'prompt', voicePrompt: text, lang: 'en-US', last: true });
    this.event('clientSpeaking', 'off');
  }
  /** Says something and waits for whatever Agent-O-Phone answers. */
  async tells(text: string, ms = 30_000) { this.says(text); return this.hears(/./, ms); }
  async presses(digits: string) {
    this.seen = this.heard.length;
    this.phone.story.push(`  ${this.phone.owner} presses ${digits}`);
    const gather = /<Gather[^>]*>/.exec(this.xml)?.[0];
    if (gather && !this.ws) return this.take((await signed(pathOf(attr(gather, 'action')!), { CallSid: this.sid, Digits: digits })).body);
    for (const digit of digits) this.send({ type: 'dtmf', digit });
  }
  hangsUp() { this.phone.story.push(`  (${this.phone.owner} hangs up)`); this.ws?.close(); }
  async ends(ms = 30_000) { await until(`the end of ${this.phone.owner}'s call`, () => this.over, ms); }
}

/** Twilio's web API: accepts what the real one accepts, so a message that is too long fails here too. */
const no = (code: number, message: string) => ({ statusCode: 400, body: { code, message, status: 400 } });
twilio.RequestClient.prototype.request = async (o: { method: string; uri: string; data?: Record<string, string>; params?: object }) => {
  const u = new URL(o.uri), d = o.data ?? {}, path = u.pathname;
  if (u.hostname === 'content.twilio.com') {
    if (o.method === 'get' || o.method === 'GET') return { statusCode: 200, body: { contents: [], meta: { key: 'contents', page: 0, page_size: 200, next_page_url: null, first_page_url: o.uri, url: o.uri } } };
    return { statusCode: 201, body: { sid: 'HXbuttons', friendly_name: 'aop_buttons' } };
  }
  if (/\/Calls\.json$/.test(path)) {
    const to = phones.get(d.To!);
    const r = new Ring(to ?? new Phone(d.To!, `unknown ${d.To}`), d.Url!, d.StatusCallback);
    // The answer to this request comes back before the phone rings.
    setTimeout(() => r.to.rings(r), 50);
    return { statusCode: 201, body: { sid: r.sid, status: 'queued', to: d.To, from: d.From } };
  }
  const old = /\/Messages\/(\w+)\.json$/.exec(path);
  if (old) return { statusCode: 200, body: { sid: old[1], body: sent.get(old[1]!) ?? '' } };
  if (/\/Messages\.json$/.test(path)) {
    const via = d.To!.startsWith('whatsapp:') ? 'whatsapp' as const : 'sms' as const, to = d.To!.replace('whatsapp:', '');
    const vars = JSON.parse(d.ContentVariables ?? '{}') as Record<string, string>;
    const template = d.ContentSid && d.ContentSid !== 'HXbuttons' ? d.ContentSid : undefined;
    const buttons = d.ContentSid === 'HXbuttons' ? [2, 4, 6].filter((n) => vars[n]).map((n) => ({ title: vars[n]!, id: vars[n + 1]! })) : [];
    const text = d.Body ?? (template ? `${template} ${JSON.stringify(vars)}` : vars[1] ?? '');
    if (!text) return no(21619, 'A text message body or media urls must be specified.');
    if (text.length > 1600) return no(21617, 'The concatenated message body exceeds the 1600 character limit.');
    if (buttons.length && (text.length > 1024 || buttons.some((b) => !b.title || b.title.length > 20 || !b.id || b.id.length > 200))) return no(63013, 'Channel policy violation: button text or id is too long.');
    if (Object.values(vars).some((v) => !v || (template && /\n|\t| {5}/.test(v)))) return no(21656, 'The ContentVariables parameter is invalid.');
    const id = sid('SM');
    sent.set(id, text);
    (phones.get(to) ?? new Phone(to, `unknown ${to}`)).gets({ text, via, buttons, template, sid: id, report: d.StatusCallback });
    return { statusCode: 201, body: { sid: id, status: 'queued', body: text } };
  }
  throw new Error(`simulation: Twilio ${o.method} ${o.uri} is not acted out`);
};

/** Twilio reports later that a message never arrived. */
export const undelivered = (t: Text) => signed(pathOf(t.report!), { MessageSid: t.sid, MessageStatus: 'undelivered', ErrorCode: '63016' });

/* ── Files, mail and apps ───────────────────────────────── */

export const media = new Map<string, { bytes: Uint8Array; type: string; name?: string }>();
/** A file someone sends in a chat: Twilio keeps it at an address only Agent-O-Phone can open. */
export function upload(bytes: Uint8Array, type: string, name?: string) {
  const url = `https://api.twilio.com/2010-04-01/Accounts/ACsimulated/Messages/MM/Media/${sid('ME')}`;
  media.set(url, { bytes, type, name });
  return { url, type };
}
export const mails: { to: string; subject: string; text: string; /** The email it answers. */ answers?: string }[] = [];
const webFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(url).hostname;
  const file = media.get(url);
  if (file) return new Response(new Uint8Array(file.bytes), { headers: { 'content-type': file.type, ...(file.name ? { 'content-disposition': `attachment; filename="${encodeURIComponent(file.name)}"` } : {}) } });
  if (host === 'messaging.twilio.com') return new Response('{"success":true}', { status: 200 });
  if (host.endsWith('agentmail.to')) {
    const reply = /\/messages\/([^/]+)\/reply$/.exec(new URL(url).pathname);
    if (!reply && !/\/messages\/send$/.test(new URL(url).pathname)) return new Response('{}', { status: 404 });
    const b = JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : '{}'))) as { to: string[]; subject: string; text: string };
    mails.push({ to: b.to[0]!, subject: b.subject ?? '', text: b.text, ...(reply ? { answers: reply[1]! } : {}) });
    return Response.json({ message_id: sid('m'), thread_id: sid('t') });
  }
  return webFetch(input, init);
};
/** An email arriving in Agent-O-Phone's inbox, signed like AgentMail's. */
export async function emailIn(m: { from: string; subject: string; text: string; proven: boolean }) {
  const body = JSON.stringify({ event_type: 'message.received', message: { message_id: sid('in'), thread_id: sid('th'), inbox_id: 'agent-o-phone@mail.invalid', from: m.from, subject: m.subject, text: m.text, extracted_text: m.text, labels: [], authentication_results: { dmarc: m.proven ? 'pass' : 'fail' } } });
  const id = sid('ev'), at = new Date();
  const r = await fetch(`${BASE}/webhooks/agentmail`, { method: 'POST', headers: { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': String(Math.floor(at.getTime() / 1000)), 'svix-signature': new Webhook(MAIL_SECRET).sign(id, at, body) }, body });
  return r.status;
}

/** What apps did, per person. */
export const did: { user: string; tool: string; args: Record<string, unknown> }[] = [];
export const uploads: { name: string; bytes: Uint8Array }[] = [];
export const connected = new Map<string, Set<string>>();
const T = (slug: string, description: string, props: string[], required = props, hint = '') => ({ slug, toolkit: slug.split('_')[0]!.toLowerCase(), name: slug, description, tags: hint ? [hint] : [], input: { required, properties: Object.fromEntries(props.map((r) => [r, { type: 'string', description: r }])) } });
const TOOLS = [
  T('GMAIL_FETCH_EMAILS', 'Search and read emails', ['query'], ['query'], 'readOnlyHint'), T('GMAIL_CREATE_EMAIL_DRAFT', 'Save a draft email without sending it', ['recipient_email', 'subject', 'body']), T('GMAIL_SEND_EMAIL', 'Send an email', ['recipient_email', 'subject', 'body']),
  T('GOOGLECALENDAR_EVENTS_LIST', 'List events between two times', ['timeMin', 'timeMax'], ['timeMin', 'timeMax'], 'readOnlyHint'), T('GOOGLECALENDAR_CREATE_EVENT', 'Create a calendar event', ['summary', 'start_datetime', 'end_datetime'], ['summary', 'start_datetime']),
  T('GOOGLECALENDAR_DELETE_EVENT', 'Delete an event by id', ['event_id'], ['event_id'], 'destructiveHint'),
];
export const day = (n: number, zone = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(Date.now() + n * 86_400_000));
const pretendApps = {
  configured: true,
  getTool: async (slug: string) => TOOLS.find((t) => t.slug === slug) ?? null,
  listTools: async (q: { toolkits: string[] }) => TOOLS.filter((t) => q.toolkits.includes(t.toolkit)),
  execute: async (user: string, tool: string, args: Record<string, unknown>) => {
    did.push({ user, tool, args });
    return { successful: true, error: null, log_id: sid('log'), data: tool === 'GMAIL_FETCH_EMAILS'
      ? { messages: [{ messageId: '1', sender: 'City Power <bill@citypower.example>', subject: 'Your bill is ready', messageText: `Your electricity bill of Rs 1240 is due on ${day(6)}.` }, { messageId: '2', sender: 'Priya <priya@acme.example>', subject: 'Lunch', messageText: 'Are we still on for lunch on Friday?' }] }
      : tool === 'GOOGLECALENDAR_EVENTS_LIST' ? { items: [{ id: 'ev1', summary: 'Dentist', start: `${day(1)}T11:00:00+05:30` }, { id: 'ev2', summary: 'Team lunch', start: `${day(1)}T13:00:00+05:30` }] } : { id: 'new1' } };
  },
  upload: async (_kit: string, _slug: string, f: { name: string; mime: string; bytes: Uint8Array }) => { uploads.push(f); return { name: f.name, mimetype: f.mime, s3key: `s3/${f.name}` }; },
  connect: async (user: string, toolkit: string) => { setTimeout(() => { connected.set(user, new Set([...(connected.get(user) ?? []), toolkit])); }, 1500); return { id: sid('ca'), redirect_url: `https://sign-in.example/${toolkit}` }; },
  connections: async (user: string) => [...(connected.get(user) ?? [])].map((toolkit) => ({ id: toolkit, toolkit, status: 'ACTIVE', created_at: null })),
  disconnect: async () => {},
};

/* ── Paddle ─────────────────────────────────────────────── */

const id = (p: string) => `${p}_${randomBytes(13).toString('hex')}`;
const checkouts = new Map<string, { id: string; subscription_id: string | null; custom_data: { aop_user: string }; [k: string]: unknown }>();
const subscriptions = new Map<string, object>();
const pretendPaddle = {
  createTransaction: async (o: { userId: string }) => { const t = { id: id('txn'), status: 'draft', subscription_id: null, customer_id: null, custom_data: { aop_user: o.userId }, billed_at: null, created_at: new Date().toISOString(), currency_code: 'USD' }; checkouts.set(t.id, t); return t; },
  transaction: async (x: string) => checkouts.get(x), subscription: async (x: string) => subscriptions.get(x), payments: async () => [], invoice: async () => 'https://paddle.invalid', portal: async () => 'https://paddle.invalid', cancel: async () => {},
};
/** Opens the payment link from a message, as a phone would. `pays` goes on to fill in a card on Paddle's page. */
export async function opensPayment(text: string, pays = true): Promise<string> {
  const page = await (await fetch(local(/https:\S+\/pay\/\S+/.exec(text)![0]))).text();
  const t = checkouts.get(/txn_\w+/.exec(page)?.[0] ?? '');
  if (!t) throw new Error(`no payment on the page: ${page.replace(/<[^>]+>/g, ' ').slice(0, 200)}`);
  if (pays) { const sub = { id: id('sub'), status: 'trialing', customer_id: id('ctm'), custom_data: t.custom_data, next_billed_at: new Date(Date.now() + 14 * 86400_000).toISOString(), scheduled_change: null }; subscriptions.set(sub.id, sub); t.subscription_id = sub.id; }
  return page;
}

/* ── Curtain up ─────────────────────────────────────────── */

export async function open() {
  const { config } = await import('../../src/config.ts');
  if (config.TWILIO_AUTH_TOKEN !== TOKEN || !config.DATABASE_URL.includes('agent-o-phone-simulate-') || config.COMPOSIO_API_KEY || config.PADDLE_API_KEY !== 'simulated' || config.CONTEXT_DEV_API_KEY || config.AGENTMAIL_API_KEY !== 'simulated') throw new Error('not sealed: a real setting was loaded');
  const { setAppsProvider } = await import('../../src/integrations/apps.ts');
  setAppsProvider(pretendApps as never);
  const { setPaddle } = await import('../../src/billing/paddle.ts');
  setPaddle(pretendPaddle as never);
  // The server's own request log would drown the conversations.
  const log = console.log, write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((s: string, ...r: never[]) => (typeof s === 'string' && s.startsWith('{"level":') ? true : write(s, ...r))) as typeof process.stdout.write;
  await import('../../src/index.ts');
  return { log };
}
export const strike = () => { try { rmSync(home, { recursive: true, force: true }); } catch { /* Windows still holds the database open; it is in the temporary folder */ } };
