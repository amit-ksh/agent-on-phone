/**
 * Points the Twilio number's voice + SMS webhooks at PUBLIC_BASE_URL. Run after starting the tunnel.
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
