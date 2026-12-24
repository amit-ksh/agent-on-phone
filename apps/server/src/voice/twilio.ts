import twilio from 'twilio';
import { config, publicUrl, relayUrl } from '../config.ts';
import { VOICES } from '../core/language.ts';

export const twilioClient = () => {
  if (!config.TWILIO_ACCOUNT_SID || !config.TWILIO_AUTH_TOKEN) throw new Error('Twilio credentials missing');
  return twilio(config.TWILIO_ACCOUNT_SID, config.TWILIO_AUTH_TOKEN);
};

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

/**
 * TwiML that hands the call to ConversationRelay. Twilio does STT/TTS; our /relay WebSocket only sees text.
 * Custom parameters arrive in the "setup" message so the relay knows if this is intake or an approval.
 */
export function conversationRelayTwiml(p: { greeting: string; assistant: string; params: Record<string, string>; /** Twilio language code, e.g. hi-IN */ code?: string }) {
  const code = p.code ?? 'en-US';
  // Each language gets a voice of people who speak it. v4 is the model Twilio recommends for native accents.
  const voice = code === 'en-US' ? ` ttsProvider="${esc(config.TTS_PROVIDER)}"${config.TTS_VOICE ? ` voice="${esc(config.TTS_VOICE)}"` : ''}`
    : ` language="${esc(code)}"${VOICES[code] ? ` ttsProvider="ElevenLabs" voice="${VOICES[code]}-v4"` : ''}`;
  const params = Object.entries(p.params).map(([k, v]) => `<Parameter name="${esc(k)}" value="${esc(v)}"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Connect action="${esc(publicUrl('/voice/connect-action'))}"><ConversationRelay url="${esc(relayUrl())}" welcomeGreeting="${esc(p.greeting)}"${voice} dtmfDetection="true" interruptible="any" reportInputDuringAgentSpeech="speech" hints="${esc(`approve,cancel,edit,not now,${p.assistant}`)}">${params}</ConversationRelay></Connect></Response>`;
}

export const sayTwiml = (text: string) => `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${esc(text)}</Say><Hangup/></Response>`;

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

/** Sends a WhatsApp message or SMS from the configured Twilio sender. Twilio reports delivery to `statusCallback`. */
export async function sendMessage(to: string, body: string, channel: 'whatsapp' | 'sms', statusCallback?: string) {
  const from = channel === 'whatsapp' ? `whatsapp:${config.TWILIO_WHATSAPP_FROM}` : config.TWILIO_PHONE_NUMBER!;
  const m = await twilioClient().messages.create({ to: channel === 'whatsapp' ? `whatsapp:${to}` : to, from, body, statusCallback });
  return m.sid;
}
