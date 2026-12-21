/**
 * Registers the AgentMail webhook for inbound mail (message.received → /webhooks/agentmail).
 * Prints the signing secret to put in AGENTMAIL_WEBHOOK_SECRET. Usage: pnpm agentmail:setup
 */
import { config, publicUrl } from '../src/config.ts';
import { agentmail } from '../src/executors/email.ts';

const url = publicUrl('/webhooks/agentmail');
const existing = await agentmail().webhooks.list();
const found = (existing.webhooks ?? []).find((w: { url: string }) => w.url === url);
if (found) { console.log(`✔ webhook already registered: ${url}`); process.exit(0); }
const inboxIds = [config.AGENTMAIL_OUTBOUND_INBOX_ID, config.AGENTMAIL_INTAKE_INBOX_ID].filter(Boolean) as string[];
const w = await agentmail().webhooks.create({ url, eventTypes: ['message.received'], inboxIds } as never);
console.log(`✔ webhook ${(w as { webhookId?: string }).webhookId} → ${url}`);
console.log('Add this to .env as AGENTMAIL_WEBHOOK_SECRET:', (w as { secret?: string }).secret);
