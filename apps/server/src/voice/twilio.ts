import twilio from 'twilio';
import { config, publicUrl, relayUrl } from '../config.ts';
import { VOICES } from '../core/language.ts';
import { one, run } from '../db/index.ts';

export const twilioClient = () => {
  if (!config.TWILIO_ACCOUNT_SID || !config.TWILIO_AUTH_TOKEN) throw new Error('Twilio credentials missing');
  return twilio(config.TWILIO_ACCOUNT_SID, config.TWILIO_AUTH_TOKEN);
};

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

/**
 * When someone has finished speaking. Twilio's model listens for a finished sentence instead of any short pause, waits a
 * little even then, and waits longer when it isn't sure. "Mm-hm" and noises don't cut Agent-O-Phone off.
 */
const TURNS = ' turnDetection="true" eotThreshold="0.8" turnMinSilence="600" speechTimeout="3000" ignoreBackchannel="true" interruptSensitivity="medium" events="speaker-events"';

/**
 * TwiML that hands the call to ConversationRelay. Twilio does STT/TTS; our /relay WebSocket only sees text.
 * Custom parameters arrive in the "setup" message so the relay knows if this is intake or an approval.
 */
export function conversationRelayTwiml(p: { greeting: string; assistant: string; params: Record<string, string>; /** Twilio language code, e.g. hi-IN */ code?: string; /** Without the extras, after a call that couldn't start with them. */ plain?: boolean }) {
  const code = p.code ?? 'en-US';
  // Each language gets a voice of people who speak it. v4 is the model Twilio recommends for native accents.
  const voice = code === 'en-US' ? ` ttsProvider="${esc(config.TTS_PROVIDER)}"${config.TTS_VOICE ? ` voice="${esc(config.TTS_VOICE)}"` : ''}`
    : ` language="${esc(code)}"${VOICES[code] ? ` ttsProvider="ElevenLabs" voice="${VOICES[code]}-v4"` : ''}`;
  const params = Object.entries(p.params).map(([k, v]) => `<Parameter name="${esc(k)}" value="${esc(v)}"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Connect action="${esc(publicUrl('/voice/connect-action'))}"><ConversationRelay url="${esc(relayUrl())}" welcomeGreeting="${esc(p.greeting)}"${voice} dtmfDetection="true" interruptible="any" reportInputDuringAgentSpeech="speech"${p.plain ? '' : TURNS} hints="${esc(`approve,cancel,edit,not now,${p.assistant}`)}">${params}</ConversationRelay></Connect></Response>`;
}

export const sayTwiml = (text: string, /** Twilio language code */ code = 'en-US') => `<?xml version="1.0" encoding="UTF-8"?><Response><Say${code === 'en-US' ? '' : ` language="${esc(code)}"`}>${esc(text)}</Say><Hangup/></Response>`;

/** Answers a WhatsApp message or SMS in the reply to Twilio itself; no text means no answer. */
export const messageTwiml = (text?: string | null) => `<?xml version="1.0" encoding="UTF-8"?><Response>${text ? `<Message>${esc(text.slice(0, 1500))}</Message>` : ''}</Response>`;

/** Asks for one key. Used where the answer must not depend on speech recognition. */
export const askKeyTwiml = (text: string, action: string, otherwise: string) => `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="dtmf" numDigits="1" timeout="10" action="${esc(publicUrl(action))}"><Pause length="1"/><Say>${esc(text)}</Say></Gather><Say>${esc(otherwise)}</Say><Hangup/></Response>`;

/** Rejects webhooks that are not signed by Twilio. Skipped only when no auth token is configured (tests). */
export function validTwilioSignature(signature: string | undefined, path: string, params: Record<string, string>) {
  if (!config.TWILIO_AUTH_TOKEN) return config.NODE_ENV === 'test';
  if (!signature || !config.PUBLIC_BASE_URL) return false;
  return twilio.validateRequest(config.TWILIO_AUTH_TOKEN, signature, publicUrl(path), params);
}

/** Sends an approved WhatsApp template, the only thing that arrives once the 24-hour window has closed. */
export async function sendTemplate(to: string, contentSid: string, variables: Record<string, string>, statusCallback?: string) {
  const m = await twilioClient().messages.create({ to: `whatsapp:${to}`, from: `whatsapp:${config.TWILIO_WHATSAPP_FROM}`, contentSid, contentVariables: JSON.stringify(variables), statusCallback });
  return m.sid;
}

/** One thing to tap under a WhatsApp message. `id` comes back to us; the user only sees the title (20 letters at most). */
export interface Button { title: string; id: string }
/** WhatsApp's limit for a message with buttons. */
export const BUTTON_BODY = 1024;

/** Twilio needs one stored layout per number of buttons; the words and ids are filled in for each message. */
export async function buttonLayout(n: number): Promise<string> {
  const key = `content:buttons:${n}`;
  const known = one<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)?.value;
  if (known) return known;
  const name = `aop_buttons_${n}`;
  const keep = (sid: string) => { run('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)', key, sid); return sid; };
  const made = (await twilioClient().content.v1.contents.list({ limit: 200 })).find((c) => c.friendlyName === name);
  if (made) return keep(made.sid);
  const actions = Array.from({ length: n }, (_, i) => ({ type: 'QUICK_REPLY' as const, title: `{{${i * 2 + 2}}}`, id: `{{${i * 2 + 3}}}` }));
  const samples = Object.fromEntries([['1', 'Hello'], ...actions.flatMap((_, i) => [[String(i * 2 + 2), 'Yes'], [String(i * 2 + 3), 'yes']])]);
  const c = await twilioClient().content.v1.contents.create({ friendlyName: name, language: 'en', variables: samples, types: { 'twilio/quick-reply': { body: '{{1}}', actions } } } as never);
  return keep(c.sid);
}

/** A WhatsApp message with up to three buttons. Only for an open chat: WhatsApp needs no approval for it there. */
export async function sendButtons(to: string, body: string, buttons: Button[], statusCallback?: string) {
  const use = buttons.slice(0, 3);
  const variables = Object.fromEntries([['1', body], ...use.flatMap((b, i) => [[String(i * 2 + 2), b.title.slice(0, 20)], [String(i * 2 + 3), b.id.slice(0, 200)]])]);
  const m = await twilioClient().messages.create({ to: `whatsapp:${to}`, from: `whatsapp:${config.TWILIO_WHATSAPP_FROM}`, contentSid: await buttonLayout(use.length), contentVariables: JSON.stringify(variables), statusCallback });
  return m.sid;
}

/** Shows "typing…" for up to 25 seconds in answer to a WhatsApp message. Only a nicety: a failure changes nothing. */
export async function showTyping(messageSid: string | undefined): Promise<boolean> {
  if (!/^(SM|MM)[0-9a-f]{32}$/i.test(messageSid ?? '') || !config.TWILIO_ACCOUNT_SID || !config.TWILIO_AUTH_TOKEN) return false;
  const auth = Buffer.from(`${config.TWILIO_ACCOUNT_SID}:${config.TWILIO_AUTH_TOKEN}`).toString('base64');
  return fetch('https://messaging.twilio.com/v3/Indicators/Typing.json', { method: 'POST', headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json' }, body: JSON.stringify({ channel: 'WHATSAPP', messageId: messageSid }), signal: AbortSignal.timeout(5000) })
    .then((r) => { if (!r.ok) console.warn(`[notify] typing: ${r.status}`); return r.ok; }, () => false);
}

/** Sends a WhatsApp message or SMS from the configured Twilio sender. Twilio reports delivery to `statusCallback`. */
export async function sendMessage(to: string, body: string, channel: 'whatsapp' | 'sms', statusCallback?: string) {
  const from = channel === 'whatsapp' ? `whatsapp:${config.TWILIO_WHATSAPP_FROM}` : config.TWILIO_PHONE_NUMBER!;
  const m = await twilioClient().messages.create({ to: channel === 'whatsapp' ? `whatsapp:${to}` : to, from, body, statusCallback });
  return m.sid;
}
