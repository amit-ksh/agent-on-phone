/**
 * Step 1 of the demo video: the real server and the real AI play one day of a user, on the stage of scripts/simulate, so
 * nothing is really called or sent. What was said and the dashboard's screens are kept in out/ for the next steps.
 *
 *   pnpm --filter @pah/server demo:capture
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { BASE, connected, open, Phone, strike, until, wait } from '../simulate/stage.ts';

const { log } = await open();
const { all, now, one, run } = await import('../../src/db/index.ts');
const { createAgentWithKey } = await import('../../src/core/apikeys.ts');
const { heardOnWhatsApp } = await import('../../src/notify/whatsapp.ts');
const out = new URL(process.env.OUT ?? './out/', import.meta.url);
mkdirSync(out, { recursive: true });

const id = 'usr_sam', sam = new Phone('+14155550123', 'Sam');
run("INSERT INTO users (id, name, phone, phone_verified_at, timezone, language, language_auto, email, channel) VALUES (?,'Sam',?,?,'America/New_York','en',0,'sam@mail.invalid','whatsapp')", id, sam.number, now());
connected.set(id, new Set(['gmail', 'googlecalendar']));
heardOnWhatsApp(id);
const steps = () => all<{ prompt: string; message: string }>('SELECT t.prompt, e.message FROM task_events e JOIN tasks t ON t.id = e.task_id ORDER BY e.id').map((s) => `    · ${s.prompt.slice(0, 40)}: ${s.message.slice(0, 200)}`).join('\n');
process.on('uncaughtException', (e) => { log(sam.story.join('\n')); log(steps()); log(`stopped: ${e.message}`); process.exit(1); });
process.on('unhandledRejection', (e) => { throw e; });
const away = () => run('UPDATE kv SET value = ? WHERE key = ?', new Date(Date.now() - 3600_000).toISOString(), `wa-in:${id}`);
const code = async () => /\b\d{6}\b/.exec((await sam.message(/\b\d{6}\b/)).text)![0];
const beat = (name: string) => { sam.story.push(`# ${name}`); log(`# ${name}`); };

/* The dashboard, signed in with a code like anyone else. */
const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, reducedMotion: 'reduce', timezoneId: 'America/New_York' });
const post = (path: string, data: object) => context.request.post(`${BASE}/api${path}`, { data, headers: { origin: BASE } });
await post('/signin', { phone: sam.number });
const ok = await post('/signin/confirm', { phone: sam.number, code: await code() });
if (!ok.ok()) throw new Error(`sign-in ${ok.status()}`);
const page = await context.newPage();
const shot = async (name: string, path: string) => { await page.goto(BASE + path); await wait(1800); await page.screenshot({ path: new URL(`${name}.png`, out).pathname.replace(/^\/(\w:)/, '$1') }); };

beat('ask');
const ask = await sam.calls(true);
await wait(300);
await ask.tells("Hi Elio. Please email City Dental at hello@citydental.example, and ask them to move my Friday visit to Monday at ten. Call me when it's ready.");
await ask.hears(/anything else/i, 20_000).catch(() => '');
ask.says('Yes. Add milk and eggs to my shopping list, and remind me tomorrow at eight to take my vitamins.');
await ask.hears(/anything else/i, 20_000);
ask.says("No, that's all. Thanks!");
await ask.ends();

beat('approve');
const ring = await sam.ring(40_000);
await shot('waiting', '/app/approvals');
const call = await ring.answer();
call.says("Yes, go ahead.");
await call.hears(/approve, edit or cancel/i, 40_000);
call.says('Edit. Say that Tuesday morning is fine too.');
await call.hears(/tuesday/i, 40_000);
call.says('Approve.');
await call.hears(/sent|anything else/i, 40_000);
call.says("No, that's it. Bye.");
await call.ends();
await wait(1500);

beat('agent');
await until('the call to be over', () => !one("SELECT 1 FROM calls WHERE user_id = ? AND status IN ('initiated','queued','ringing','answered','in-progress')", id), 20_000);
await wait(6000); // right after a call, what is left comes as a message
away();
const key = createAgentWithKey(id, 'Claude').key;
const r = await fetch(`${BASE}/v1/approvals`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ summary: 'Pay the invoice', action: { type: 'payment', payload: { payee: 'Acme Design', amount_cents: 24000, currency: 'USD', reference: 'Invoice 1042' } }, expires_in: 600 }) });
log(`agent asked: ${r.status} ${(await r.text()).slice(0, 200)}`);
const pay = await (await sam.ring(60_000)).answer();
pay.says('Yes, what is it?');
await pay.hears(/approve, edit or cancel/i, 40_000);
pay.says('Approve.');
await pay.hears(/code/i, 20_000);
pay.says((await code()).split('').join(' '));
await pay.hears(/approved/i, 20_000);
pay.says("That's all, thanks.");
await pay.ends();

beat('chat');
heardOnWhatsApp(id);
await sam.writes("Email Priya at priya@acme.example that I'm running ten minutes late");
const asked = await sam.message(/should i do this/i, 90_000);
await sam.writes('', { button: asked.buttons[0] });
await sam.message(/sent|email/i, 40_000);
await wait(1500);
await shot('home', '/app'); await shot('jobs', '/app/jobs'); await shot('approvals', '/app/approvals'); await shot('knows', '/app/knows');
await page.goto(`${BASE}/`); await wait(2500); await page.screenshot({ path: new URL('landing.png', out).pathname.replace(/^\/(\w:)/, '$1') });

await until('the reminder', () => one("SELECT 1 FROM goals WHERE user_id = ? AND status = 'running'", id), 20_000).catch(() => {});
writeFileSync(new URL('story.json', out), JSON.stringify({ story: sam.story, buttons: asked.buttons }, null, 2));
log(sam.story.join('\n'));
await browser.close();
strike();
process.exit(0);
