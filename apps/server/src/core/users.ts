import { config } from '../config.ts';
import { one, run } from '../db/index.ts';

export interface User {
  id: string;
  name: string;
  assistant_name: string;
  email: string | null;
  phone: string | null;
  phone_verified_at: string | null;
  timezone: string;
  language: string;
  language_auto: number;
  safety_preset: 'cautious' | 'balanced' | 'custom';
  paused_until: string | null;
  sms_only: number;
  always_call: number;
  quiet_hours_json: string | null;
  inbox_id: string | null;
}

/**
 * Hackathon scope is single-user ("owner"). Multi-user accounts are a planned cut (docs/07).
 * The owner's phone comes from OWNER_PHONE_NUMBER until the dashboard verification flow sets it.
 */
export const OWNER_ID = 'usr_owner';

export function ensureOwner(): User {
  const existing = one<User>('SELECT * FROM users WHERE id = ?', OWNER_ID);
  if (!existing) {
    run(
      'INSERT INTO users (id, name, email, phone, phone_verified_at, inbox_id) VALUES (?,?,?,?,?,?)',
      OWNER_ID, config.OWNER_NAME, config.OWNER_EMAIL ?? null, config.OWNER_PHONE_NUMBER ?? null,
      config.OWNER_PHONE_NUMBER ? new Date().toISOString() : null, config.AGENTMAIL_OUTBOUND_INBOX_ID ?? null,
    );
  } else {
    if (config.OWNER_PHONE_NUMBER && !existing.phone) run('UPDATE users SET phone = ?, phone_verified_at = ? WHERE id = ?', config.OWNER_PHONE_NUMBER, new Date().toISOString(), OWNER_ID);
    if (config.OWNER_EMAIL && !existing.email) run('UPDATE users SET email = ? WHERE id = ?', config.OWNER_EMAIL, OWNER_ID);
  }
  return one<User>('SELECT * FROM users WHERE id = ?', OWNER_ID)!;
}

export const getUser = (id: string) => one<User>('SELECT * FROM users WHERE id = ?', id);

/** Inbound caller → user. Inbound calls can create tasks but never approve (caller ID can be spoofed). */
export const userByPhone = (phone: string) => one<User>('SELECT * FROM users WHERE phone = ? AND phone_verified_at IS NOT NULL', phone);
