/**
 * Creates Agent-O-Phone's three WhatsApp templates in Twilio and sends them to WhatsApp for approval. Run once:
 *   pnpm --filter @pah/server whatsapp:templates            shows what exists and its approval status
 *   pnpm --filter @pah/server whatsapp:templates --submit   creates what's missing and submits it
 * Then put the printed lines in .env. Until they are approved, Agent-O-Phone emails you instead, as before.
 */
import { config } from '../src/config.ts';

const auth = `Basic ${Buffer.from(`${config.TWILIO_ACCOUNT_SID}:${config.TWILIO_AUTH_TOKEN}`).toString('base64')}`;
async function api(path: string, body?: unknown) {
  const r = await fetch(`https://content.twilio.com/v1/${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: auth, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
  const j = await r.json() as Record<string, any>;
  if (!r.ok) throw new Error(`${path}: ${j.message ?? r.status}`);
  return j;
}

const reply = (body: string, title: string) => ({ 'twilio/quick-reply': { body, actions: [{ type: 'QUICK_REPLY', title, id: 'show' }] } });
/** They say that something is waiting, never what: the details follow once the user replies. */
const TEMPLATES = [
  { env: 'TWILIO_TEMPLATE_ASK', name: 'kerr_needs_answer', category: 'UTILITY', variables: { 1: 'Sam', 2: 'Agent-O-Phone' }, types: reply('Hi {{1}}, your assistant {{2}} has a request that needs your answer before it can go ahead. Reply here to see it.', 'Show me') },
  { env: 'TWILIO_TEMPLATE_UPDATE', name: 'kerr_update_ready', category: 'UTILITY', variables: { 1: 'Sam', 2: 'Agent-O-Phone' }, types: reply('Hi {{1}}, your assistant {{2}} finished something you asked for. Reply here to see the update.', 'Show me') },
  { env: 'TWILIO_TEMPLATE_CODE', name: 'kerr_code', category: 'AUTHENTICATION', variables: { 1: '123456' }, types: { 'whatsapp/authentication': { add_security_recommendation: true, code_expiration_minutes: 5, actions: [{ type: 'COPY_CODE', copy_code_text: 'Copy code' }] } } },
];

const submit = process.argv.includes('--submit');
const existing = (await api('Content?PageSize=100')).contents as Array<{ sid: string; friendly_name: string }>;
for (const t of TEMPLATES) {
  let sid = existing.find((c) => c.friendly_name === t.name)?.sid;
  if (!sid && submit) sid = (await api('Content', { friendly_name: t.name, language: 'en', variables: t.variables, types: t.types })).sid as string;
  if (!sid) { console.log(`- ${t.name}: not created yet`); continue; }
  let status = (await api(`Content/${sid}/ApprovalRequests`).catch(() => null))?.whatsapp?.status as string | undefined;
  if (submit && (!status || status === 'unsubmitted')) status = (await api(`Content/${sid}/ApprovalRequests/whatsapp`, { name: t.name, category: t.category })).status as string;
  console.log(`${status === 'approved' ? '✔' : '…'} ${t.name}: ${status ?? 'unsubmitted'}\n  ${t.env}=${sid}`);
}
if (!submit) console.log('\nRun again with --submit to create and submit what is missing.');
