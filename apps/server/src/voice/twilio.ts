import twilio from 'twilio';
import { config, publicUrl, relayUrl } from '../config.ts';
import { LANGUAGES } from '../core/language.ts';

export const twilioClient = () => {
  if (!config.TWILIO_ACCOUNT_SID || !config.TWILIO_AUTH_TOKEN) throw new Error('Twilio credentials missing');
  return twilio(config.TWILIO_ACCOUNT_SID, config.TWILIO_AUTH_TOKEN);
};

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

/**
 * TwiML that hands the call to ConversationRelay. Twilio does STT/TTS; our /relay WebSocket only sees text.
 * Custom parameters arrive in the "setup" message so the relay knows if this is intake or an approval.
 */
export function conversationRelayTwiml(p: { greeting: string; assistant: string; params: Record<string, string>; language?: string }) {
  const call = LANGUAGES[p.language ?? 'en']?.call ?? 'en-US';
  // Other languages use Twilio's own choice of voice and speech model for them; `multi` needs these two providers.
  const voice = call === 'en-US' ? ` ttsProvider="${esc(config.TTS_PROVIDER)}"${config.TTS_VOICE ? ` voice="${esc(config.TTS_VOICE)}"` : ''}`
    : ` language="${call}"${call === 'multi' ? ' ttsProvider="ElevenLabs" transcriptionProvider="Deepgram"' : ''}`;
  const params = Object.entries(p.params).map(([k, v]) => `<Parameter name="${esc(k)}" value="${esc(v)}"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Connect action="${esc(publicUrl('/voice/connect-action'))}"><ConversationRelay url="${esc(relayUrl())}" welcomeGreeting="${esc(p.greeting)}"${voice} dtmfDetection="true" interruptible="any" reportInputDuringAgentSpeech="speech" hints="${esc(`approve,cancel,edit,not now,${p.assistant}`)}">${params}</ConversationRelay></Connect></Response>`;
}

export const sayTwiml = (text: string) => `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${esc(text)}</Say><Hangup/></Response>`;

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
