/**
 * Points the Twilio number's voice, SMS and WhatsApp webhooks at PUBLIC_BASE_URL. Run after starting the tunnel.
 * Usage: pnpm twilio:configure
 */
import { config, publicUrl } from '../src/config.ts';
import { twilioClient } from '../src/voice/twilio.ts';

const c = twilioClient();
const [n] = await c.incomingPhoneNumbers.list({ phoneNumber: config.TWILIO_PHONE_NUMBER });
if (!n) throw new Error(`number ${config.TWILIO_PHONE_NUMBER} not found on this account`);
await c.incomingPhoneNumbers(n.sid).update({
  voiceUrl: publicUrl('/voice/inbound'), voiceMethod: 'POST',
  statusCallback: publicUrl('/voice/status'), statusCallbackMethod: 'POST',
  smsUrl: publicUrl('/sms/inbound'), smsMethod: 'POST',
});
console.log(`✔ ${n.phoneNumber} → ${publicUrl('/voice/inbound')} (voice), ${publicUrl('/sms/inbound')} (sms)`);

// WhatsApp has its own webhook, set on the sender. Twilio's shared sandbox number can only be set in the console.
const auth = `Basic ${Buffer.from(`${config.TWILIO_ACCOUNT_SID}:${config.TWILIO_AUTH_TOKEN}`).toString('base64')}`;
const api = async (path: string, body?: object) => {
  const r = await fetch(`https://messaging.twilio.com/v2/Channels/Senders${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: auth, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(`WhatsApp sender: ${r.status} ${j.message ?? ''}`);
  return j;
};
const { senders = [] } = await api('?Channel=whatsapp&PageSize=50');
const sender = senders.find((s: { sender_id: string }) => s.sender_id === `whatsapp:${config.TWILIO_WHATSAPP_FROM}`);
if (!sender || config.TWILIO_WHATSAPP_FROM === '+14155238886') console.log(`– WhatsApp: ${config.TWILIO_WHATSAPP_FROM} is not your own sender; set its webhook in the Twilio console to ${publicUrl('/sms/inbound')}`);
else {
  // Send back only the fields that are set: Twilio accepts empty ones and then silently drops the whole update.
  const { webhook } = await api(`/${sender.sid}`);
  const current = Object.fromEntries(Object.entries(webhook ?? {}).filter(([, v]) => v));
  const url = publicUrl('/sms/inbound');
  await api(`/${sender.sid}`, { webhook: { ...current, callback_url: url, callback_method: 'POST' } });
  // The update is applied in the background, so check that it really took.
  let saved = false;
  for (let i = 0; i < 10 && !saved; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const s = await api(`/${sender.sid}`);
    saved = s.status === 'ONLINE' && s.webhook?.callback_url === url;
  }
  if (!saved) throw new Error('Twilio did not save the WhatsApp webhook; run this again');
  console.log(`✔ WhatsApp ${config.TWILIO_WHATSAPP_FROM} → ${url}`);
}
