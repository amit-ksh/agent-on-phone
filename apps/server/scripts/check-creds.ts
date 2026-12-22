/** Verifies every integration with read-only calls. Prints no secrets. Usage: pnpm check:creds */
import { config } from '../src/config.ts';
import { twilioClient } from '../src/voice/twilio.ts';
import { agentmail } from '../src/executors/email.ts';
import { readPage } from '../src/agent/web.ts';
import { runLookup } from '../src/agent/lookups.ts';
import { chat } from '../src/llm/index.ts';

const check = async (name: string, fn: () => Promise<string>) => {
  try { console.log(`✔ ${name}: ${await fn()}`); } catch (e) { console.log(`✘ ${name}: ${(e as Error).message}`); process.exitCode = 1; }
};

await check('Twilio', async () => {
  const c = twilioClient();
  const acct = await c.api.v2010.accounts(config.TWILIO_ACCOUNT_SID!).fetch();
  const nums = await c.incomingPhoneNumbers.list({ phoneNumber: config.TWILIO_PHONE_NUMBER });
  const n = nums[0];
  return `account ${acct.status}/${acct.type}; ${config.TWILIO_PHONE_NUMBER} voice=${n?.capabilities.voice} sms=${n?.capabilities.sms} voiceUrl=${n?.voiceUrl || '(not set: pnpm twilio:configure)'}`;
});
await check('AgentMail', async () => {
  const r = await agentmail().inboxes.list();
  return `${r.inboxes?.length ?? 0} inbox(es); outbound=${config.AGENTMAIL_OUTBOUND_INBOX_ID ?? '(unset)'}`;
});
await check('context.dev', async () => `scraped ${(await readPage('https://example.com')).markdown.length} chars`);
if (config.TREG_TOKEN) await check('treg', async () => {
  const r = await runLookup({ userId: 'check', taskId: 'check-creds', lookup: 'treg.stocks.quote.live', input: { symbol: 'TWLO' } });
  if (r.error) throw new Error(r.error);
  return 'live lookup answered';
});
for (const tier of ['fast', 'smart'] as const) {
  await check(`LLM ${tier}`, async () => {
    const t = Date.now();
    const m = await chat(tier, [{ role: 'user', content: 'Reply with OK' }], { maxTokens: 5 });
    return `${m.provider}:${m.model} said "${m.text.trim()}" in ${Date.now() - t}ms`;
  });
}
console.log(`\nPUBLIC_BASE_URL=${config.PUBLIC_BASE_URL ?? '(unset)'}  OWNER_PHONE_NUMBER=${config.OWNER_PHONE_NUMBER ? 'set' : '(unset)'}`);
