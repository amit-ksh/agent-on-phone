import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const rootEnv = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(rootEnv) && process.env.NODE_ENV !== 'test') process.loadEnvFile(rootEnv);

const opt = z.string().optional().transform((v) => (v ? v : undefined));

const Env = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(8080),
  PUBLIC_BASE_URL: opt,
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  DASHBOARD_TOKEN: opt,
  OWNER_EMAIL: opt,

  TWILIO_ACCOUNT_SID: opt,
  TWILIO_AUTH_TOKEN: opt,
  TWILIO_PHONE_NUMBER: opt,
  TWILIO_VERIFY_SERVICE_SID: opt,
  // Messages to the user (codes, receipts, sign-in links): WhatsApp by default; SMS needs US carrier registration.
  MESSAGE_CHANNEL: z.enum(['whatsapp', 'sms']).default('whatsapp'),
  TWILIO_WHATSAPP_FROM: z.string().default('+14155238886'), // Twilio's WhatsApp sandbox number
  // Approved WhatsApp templates for messages more than 24 h after the user's last one (scripts/whatsapp-templates.ts).
  TWILIO_TEMPLATE_ASK: opt,
  TWILIO_TEMPLATE_UPDATE: opt,
  TWILIO_TEMPLATE_CODE: opt,
  OWNER_PHONE_NUMBER: opt,
  OWNER_NAME: z.string().optional().transform((v) => v || 'there'),
  TTS_PROVIDER: z.string().default('ElevenLabs'),
  TTS_VOICE: opt,

  AGENTMAIL_API_KEY: opt,
  AGENTMAIL_WEBHOOK_SECRET: opt,
  AGENTMAIL_OUTBOUND_INBOX_ID: opt,
  AGENTMAIL_INTAKE_INBOX_ID: opt,

  CONTEXT_DEV_API_KEY: opt,
  COMPOSIO_API_KEY: opt,
  // treg: paid-per-call live data (jobs, travel, places, prices). Lookups only; see src/agent/lookups.ts.
  TREG_TOKEN: opt,
  TREG_MAX_CALL_USD: z.coerce.number().positive().default(0.05),
  TREG_DAILY_USD: z.coerce.number().nonnegative().default(1), // per user, resets at 00:00 UTC
  TREG_DAILY_TOTAL_USD: z.coerce.number().nonnegative().default(5), // everyone together

  // Finding things to buy in shops that run on Shopify (src/stores/catalog.ts). Using it means accepting Shopify's API
  // terms, so it is off until you turn it on. The id and secret are free and give Agent-O-Phone its own request limit.
  SHOPPING: z.enum(['on', 'off']).default('off'),
  SHOPIFY_CLIENT_ID: opt,
  SHOPIFY_CLIENT_SECRET: opt,

  // Voice messages: any OpenAI-compatible speech service. Without a key, a small model runs on this computer.
  STT_BASE_URL: z.string().default('https://api.groq.com/openai/v1'),
  STT_API_KEY: opt,
  STT_MODEL: z.string().default('whisper-large-v3'),

  // Website forms use Chrome or Edge if installed; set a path to use another Chromium.
  BROWSER_PATH: opt,

  // Who can join, and what one person can use in a day (the owner has no limit). See src/signup and src/core/limits.ts.
  SIGNUPS: z.enum(['open', 'closed']).default('open'),
  /** Whether someone without an account can hear what Agent-O-Phone does on a call (voice/demo.ts). */
  DEMO_CALLS: z.enum(['on', 'off']).default('on'),
  MAX_USERS: z.coerce.number().int().positive().default(100),
  /** Tasks worked on at the same time. They mostly wait for the AI, so this is about its limits more than the server's. */
  TASKS_AT_ONCE: z.coerce.number().int().min(1).max(200).default(20),
  USER_DAILY_TASKS: z.coerce.number().int().positive().default(50),
  USER_DAILY_CALLS: z.coerce.number().int().positive().default(15),

  // Paid plans (src/billing). Off without both. The client token is public by design; the API key is not.
  PADDLE_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  PADDLE_API_KEY: opt,
  PADDLE_CLIENT_TOKEN: opt,
  PADDLE_WEBHOOK_SECRET: opt,

  // LLM: see src/llm/index.ts. Each tier is "provider:model"; the legacy LLM_*_MODEL vars apply to LLM_PROVIDER.
  LLM_PROVIDER: z.string().default('openai'),
  LLM_FAST: opt,
  LLM_SMART: opt,
  LLM_FALLBACK: opt,
  LLM_BASE_URL: z.string().default('https://api.tokenfactory.nebius.com/v1'),
  LLM_API_KEY: opt,
  LLM_FAST_MODEL: opt,
  LLM_SMART_MODEL: opt,
  LLM_EXTRA_BODY: z.string().default('{}').transform((s) => JSON.parse(s) as Record<string, unknown>),
  LLM_EFFORT_FAST: z.enum(['', 'low', 'medium', 'high', 'xhigh', 'max']).default('low'),
  LLM_EFFORT_SMART: z.enum(['', 'low', 'medium', 'high', 'xhigh', 'max']).default('high'),
  LLM_TIMEOUT_FAST_MS: z.coerce.number().default(20_000),
  LLM_TIMEOUT_SMART_MS: z.coerce.number().default(90_000),
  LLM_SERVER_FALLBACKS: z.enum(['on', 'off']).default('on'),
  AWS_REGION: opt,

  DATABASE_URL: z.string().default('file:./data/pah.db'),
  // A daily copy of the database in production (src/jobs/housekeeping.ts), from apps/server or absolute.
  BACKUP_DIR: z.string().default('./data/backups'),
  // A second copy somewhere else (src/jobs/offsite.ts): the bucket's address at any S3-compatible storage, and a
  // password only you know. Without the password the copies can't be opened.
  BACKUP_S3_URL: opt,
  BACKUP_S3_REGION: opt, // read from the address at AWS, Cloudflare R2 and Backblaze
  BACKUP_S3_KEY: opt,
  BACKUP_S3_SECRET: opt,
  BACKUP_PASSWORD: opt,
  // How many proxies stand between the internet and this server (a tunnel or load balancer is one).
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
  // Shown on the privacy and terms pages: who runs this server, and where people can write.
  LEGAL_NAME: opt,
  SUPPORT_EMAIL: opt,
  WEBHOOK_SIGNING_SECRET: z.string().default('dev-webhook-secret'),
  API_KEY_PEPPER: z.string().default('dev-pepper'),
});

export const config = Env.parse(process.env);
export type Config = typeof config;

export const isProd = config.NODE_ENV === 'production';

/** wss:// URL Twilio ConversationRelay connects to. */
export function relayUrl(): string {
  if (!config.PUBLIC_BASE_URL) throw new Error('PUBLIC_BASE_URL is not set (start a tunnel: pnpm tunnel)');
  return config.PUBLIC_BASE_URL.replace(/^http/, 'ws').replace(/\/$/, '') + '/relay';
}

export function publicUrl(path: string): string {
  if (!config.PUBLIC_BASE_URL) throw new Error('PUBLIC_BASE_URL is not set');
  return config.PUBLIC_BASE_URL.replace(/\/$/, '') + path;
}
