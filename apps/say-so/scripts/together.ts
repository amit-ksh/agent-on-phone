/**
 * Say-So and the real Agent-O-Phone server, side by side on this computer. Fly's gateway is played by a small stand-in
 * that adds the key, like the Custom API connector does; the phone network is played by apps/server/scripts/simulate.
 *   cd apps/server && pnpm exec tsx ../say-so/scripts/together.ts
 */
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BASE, connected, did, open, Phone, strike, until } from '../../server/scripts/simulate/stage.ts';

const { log } = await open();
const { now, run } = await import('../../server/src/db/index.ts');
const { createAgentWithKey } = await import('../../server/src/core/apikeys.ts');
const { heardOnWhatsApp } = await import('../../server/src/notify/whatsapp.ts');
const sam = new Phone('+14155550123', 'Sam');
run("INSERT INTO users (id, name, phone, phone_verified_at, timezone, language, language_auto, channel) VALUES ('usr_sam','Sam',?,?,'America/New_York','en',0,'whatsapp')", sam.number, now());
connected.set('usr_sam', new Set(['gmail', 'googlecalendar'])); heardOnWhatsApp('usr_sam');
const { key } = createAgentWithKey('usr_sam', 'Say-So');

type Call = [string, object];
let brain: (m: { role: string }[]) => Call[] = () => [];
const gate = createServer(async (req, res) => {
  const parts: Buffer[] = []; for await (const p of req) parts.push(p as Buffer);
  const body = Buffer.concat(parts), path = req.url!.replace('/gw', ''), base = `http://localhost:${(gate.address() as AddressInfo).port}/gw`;
  const json = (x: unknown) => void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(x));
  if (path === '/list') return json({ connections: ['fireworks', 'custom_api'].map((p) => ({ provider: p, display_name: p === 'custom_api' ? 'Agent-O-Phone' : p, gateway_base_url: `${base}/${p}` })) });
  if (path.startsWith('/fireworks')) return json({ choices: [{ message: { content: null, tool_calls: brain(JSON.parse(body.toString()).messages).map(([name, a], i) => ({ id: `c${i}`, function: { name, arguments: JSON.stringify(a) } })) } }] });
  const r = await fetch(BASE + path.replace('/custom_api', ''), { method: req.method, headers: { authorization: `Bearer ${key}`, ...(body.length ? { 'content-type': 'application/json' } : {}) }, ...(body.length ? { body } : {}) });
  res.writeHead(r.status, { 'content-type': 'application/json' }).end(await r.text()); // cookies stay behind, as at Fly
});
await new Promise<void>((r) => gate.listen(0, r));
Object.assign(process.env, { GATEWAY: `http://localhost:${(gate.address() as AddressInfo).port}/gw`, DATA_DIR: mkdtempSync(join(tmpdir(), 'say-so-')), APP_SECRET: 's'.repeat(40), OWNER_PHONE: sam.number, OWNER_NAME: 'Sam', PUBLIC_URL: '' });
const { begin, follow } = await import('../src/agent.ts');
const { get } = await import('../src/db.ts');
const { checkCode, sendCode } = await import('../src/session.ts');
follow();
let bad = 0;
const ok = (is: unknown, what: string) => { log(`${is ? '✔' : '✘'} ${what}`); if (!is) bad++; };
const does = (...calls: Call[]) => { brain = (m) => (m.some((x) => x.role === 'tool') ? [['finish', { answer: 'Elio will ask you.' }]] : calls); };
const mails = () => did.filter((d) => d.tool === 'GMAIL_SEND_EMAIL');

ok(await sendCode(sam.number, 'message') === null, 'Agent-O-Phone sends its own sign-in code');
const code = /\b\d{6}\b/.exec((await sam.message(/sign-in code/i)).text)![0];
ok(await checkCode(sam.number, '000000') !== null, `a wrong code is refused: ${await checkCode(sam.number, '111111')}`);
ok(await checkCode(sam.number, code) === null, 'the right one is accepted');

does(['write_email', { to: 'priya@acme.example', subject: 'Kitchen', body: 'Hi Priya,\n\nThe kitchen is ready.\n\nSam' }]);
let n = begin({ source: 'typed', words: 'Email Priya at priya@acme.example that the kitchen is ready' });
const asked = await sam.message(/should i do this/i, 60_000);
ok(/Say-So/.test(asked.text) && /priya@acme\.example/.test(asked.text), `Elio asks: ${asked.text.slice(0, 160).replace(/\n/g, ' / ')}`);
ok(!mails().length && get(n.id)!.status === 'waiting', 'nothing is sent before the yes');
await sam.writes('YES');
await until('the note to be over', () => get(n.id)!.status === 'done', 40_000).catch((e: Error) => ok(false, e.message));
n = get(n.id)!;
ok(mails().length === 1 && n.asked[0]!.state === 'yes', `sent once after the yes, and the note knows: ${n.steps.at(-1)!.text}`);
ok(n.asked[0]!.receipt?.split('.').length === 3, 'with a signed receipt');

n = begin({ source: 'typed', words: 'Email Priya at priya@acme.example that I am late' });
await sam.message(/should i do this/i, 60_000); await sam.writes('NO');
await until('the no to arrive', () => get(n.id)!.status === 'done', 40_000).catch((e: Error) => ok(false, e.message));
ok(mails().length === 1 && get(n.id)!.asked[0]!.state === 'no', 'a no sends nothing');
strike();
process.exit(bad ? 1 : 0);
