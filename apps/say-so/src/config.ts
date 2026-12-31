import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';

const env = process.env;
export const config = {
  port: Number(env.PORT ?? 8787),
  /** Where people and Agent-O-Phone reach this Sprite. */
  publicUrl: (env.PUBLIC_URL ?? '').replace(/\/$/, ''),
  dataDir: env.DATA_DIR ?? 'data',
  /** Signs the sign-in cookie and the addresses Elio calls back. Made on the Sprite, never leaves it. */
  secret: env.APP_SECRET ?? '',
  /** The one person this agent works for, in the form +14155550123. */
  ownerPhone: env.OWNER_PHONE ?? '',
  ownerName: env.OWNER_NAME ?? '',
  /** Voice notes by email count only from here, and results go nowhere else. */
  ownerEmail: (env.OWNER_EMAIL ?? '').toLowerCase(),
  timeZone: env.TIME_ZONE ?? 'UTC',
  /** Fly's connector gateway. It answers for the Sprite that asks, so there is no key here or anywhere in this code. */
  gateway: (env.GATEWAY ?? 'http://sprite.internal/v1/gateway').replace(/\/$/, ''),
  models: { openrouter: env.OPENROUTER_MODEL ?? 'moonshotai/kimi-k3', fireworks: env.FIREWORKS_MODEL ?? 'accounts/fireworks/models/kimi-k3' } as Record<string, string>,
  /** Names of buckets are shared by everybody at Tigris, so this one ends in something of this Sprite's own. */
  bucket: env.TIGRIS_BUCKET ?? `say-so-${createHash('sha256').update(env.PUBLIC_URL ?? 'here').digest('hex').slice(0, 12)}`,
  index: env.PINECONE_INDEX ?? 'say-so',
};
mkdirSync(`${config.dataDir}/voice`, { recursive: true });
