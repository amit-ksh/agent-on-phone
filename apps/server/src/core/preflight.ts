import type { Config } from '../config.ts';

/**
 * What has to be right before real people use this server. In production it refuses to start with settings that are
 * unsafe or can't work, and says what is only half done.
 */
export function preflight(c: Config): { stop: string[]; warn: string[] } {
  const stop: string[] = [], warn: string[] = [];
  const need = (ok: unknown, text: string) => { if (!ok) stop.push(text); };
  const want = (ok: unknown, text: string) => { if (!ok) warn.push(text); };
  need(c.API_KEY_PEPPER !== 'dev-pepper' && c.API_KEY_PEPPER.length >= 32, 'API_KEY_PEPPER must be a random secret (openssl rand -hex 32). Sign-in codes and agent keys depend on it.');
  need(c.WEBHOOK_SIGNING_SECRET !== 'dev-webhook-secret' && c.WEBHOOK_SIGNING_SECRET.length >= 32, 'WEBHOOK_SIGNING_SECRET must be a random secret (openssl rand -hex 32).');
  need(c.PUBLIC_BASE_URL?.startsWith('https://'), 'PUBLIC_BASE_URL must be the https:// address people and Twilio reach.');
  need(c.TWILIO_ACCOUNT_SID && c.TWILIO_AUTH_TOKEN && c.TWILIO_PHONE_NUMBER, 'TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_PHONE_NUMBER are needed for calls, messages and sign-in codes.');
  need(!c.DASHBOARD_TOKEN || c.DASHBOARD_TOKEN.length >= 32, 'DASHBOARD_TOKEN opens the owner\'s dashboard: leave it empty, or make it a long random secret.');
  want(!/trycloudflare\.com/.test(c.PUBLIC_BASE_URL ?? ''), 'PUBLIC_BASE_URL is a temporary tunnel address; it changes when the tunnel restarts.');
  want(c.MESSAGE_CHANNEL !== 'whatsapp' || c.TWILIO_WHATSAPP_FROM !== '+14155238886', "TWILIO_WHATSAPP_FROM is Twilio's sandbox: only people who joined the sandbox can write to it.");
  want(c.MESSAGE_CHANNEL !== 'whatsapp' || (c.TWILIO_TEMPLATE_ASK && c.TWILIO_TEMPLATE_UPDATE && c.TWILIO_TEMPLATE_CODE), 'WhatsApp templates are missing: 24 hours after someone\'s last message, nothing reaches them on WhatsApp, sign-in codes included.');
  want(c.AGENTMAIL_API_KEY && c.AGENTMAIL_OUTBOUND_INBOX_ID, 'AgentMail is not set up: no reports, and no fallback when a message fails.');
  want(!c.AGENTMAIL_API_KEY || c.AGENTMAIL_WEBHOOK_SECRET, 'AGENTMAIL_WEBHOOK_SECRET is missing: inbound email is refused.');
  want(!c.PADDLE_API_KEY || c.PADDLE_ENV === 'production', 'Paddle is in test mode: nobody is really charged.');
  want(c.LEGAL_NAME && c.SUPPORT_EMAIL, 'LEGAL_NAME and SUPPORT_EMAIL are missing: the privacy and terms pages don\'t say who runs this or how to reach you.');
  const away = [c.BACKUP_S3_URL, c.BACKUP_S3_KEY, c.BACKUP_S3_SECRET, c.BACKUP_PASSWORD].filter(Boolean).length;
  need(away === 0 || away === 4, 'Backups elsewhere are half set up: BACKUP_S3_URL, BACKUP_S3_KEY, BACKUP_S3_SECRET and BACKUP_PASSWORD go together.');
  need(!c.BACKUP_PASSWORD || c.BACKUP_PASSWORD.length >= 16, 'BACKUP_PASSWORD must have at least 16 characters.');
  want(away, 'BACKUP_S3_URL is not set: backups are only on this server, and are lost if its disk is.');
  want(c.SHOPPING === 'off' || (c.SHOPIFY_CLIENT_ID && c.SHOPIFY_CLIENT_SECRET), 'SHOPPING is on without SHOPIFY_CLIENT_ID: product search shares one limit with everybody and can stop answering.');
  want(c.LLM_FALLBACK, 'LLM_FALLBACK is not set: if the AI provider is down, every task fails.');
  return { stop, warn };
}
