/**
 * How much one server can do: many people write at the same moment, every other request needs a yes, and everyone says
 * yes at once. The server is the real one with a real database file; Twilio, the apps and the AI are stand-ins, and the
 * AI takes as long as the real one does. Nothing leaves this computer.
 *
 *   pnpm --filter @pah/server load              250 people, 500 requests
 *   pnpm --filter @pah/server load 1000         more people
 *   TASKS_AT_ONCE=40 pnpm --filter @pah/server load
 */
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { connected, did, open, Phone, PORT, strike, until, wait } from './simulate/stage.ts';

const PEOPLE = Number(process.argv[2] ?? 250);
const AI_MS = () => 600 + Math.random() * 900;
process.env.LLM_FAST = process.env.LLM_SMART = 'load:any';
process.env.MAX_USERS = String(PEOPLE + 10);

const { registerProvider } = await import('../src/llm/index.ts');
let thinking = 0, most = 0;
registerProvider({
  name: 'load',
  async chat(_m: string, messages: { role: string; content: string }[], o: { json?: boolean; tools?: { name: string }[] }) {
    most = Math.max(most, ++thinking);
    await wait(AI_MS());
    thinking--;
    const system = messages[0]!.content, asked = messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
    const reply = (text: string, toolCalls: object[] = []) => ({ text, toolCalls, stop: toolCalls.length ? 'tool_use' : 'end', provider: 'load', model: 'any', message: { role: 'assistant', content: text, ...(toolCalls.length ? { toolCalls } : {}) } });
    if (o.tools) {
      const mail = /Task: Email (\S+@\S+)/.exec(asked)?.[1], prepared = messages.some((m) => m.role === 'tool');
      return mail && !prepared ? reply('', [{ id: 'c1', name: 'propose_email', args: { to: [mail], summary: 'late', subject: 'Running late', body: 'Hi,\n\nI am running ten minutes late.' } }])
        : reply('', [{ id: 'c2', name: 'finish', args: { spoken: 'All done.', details: '' } }]);
    }
    if (system.startsWith('You route requests')) return reply(JSON.stringify({ controls: [], refers: false, means: null, task: 'x', ongoing: false, urgent: false, call_me: false, language: 'en', recipe: null }));
    return reply(o.json ? '{}' : 'It says you are running late.');
  },
  async *stream() { yield '{}'; },
} as never);

const { log } = await open();
const { all, now, one, run } = await import('../src/db/index.ts');
const { heardOnWhatsApp } = await import('../src/notify/whatsapp.ts');
const n = (sql: string) => one<{ n: number }>(sql)!.n;
const people = Array.from({ length: PEOPLE }, (_, i) => {
  const id = `usr_load_${i}`, phone = new Phone(`+9197${String(10_000_000 + i)}`, `P${i}`);
  run("INSERT INTO users (id, name, phone, phone_verified_at, timezone, language, language_auto, channel) VALUES (?,?,?,?,'Asia/Kolkata','en',0,'whatsapp')", id, `P${i}`, phone.number, now());
  connected.set(id, new Set(['gmail'])); heardOnWhatsApp(id);
  return { id, phone };
});

const lag = monitorEventLoopDelay({ resolution: 10 }); lag.enable();
const took = (ms: number[]) => { const s = [...ms].sort((a, b) => a - b); return `typical ${Math.round(s[s.length >> 1]!)} ms, 95 in 100 within ${Math.round(s[Math.floor(s.length * 0.95)]!)} ms`; };
const page: number[] = [], webhook: number[] = [];
let going = true;
const visits = (async () => { while (going) { const t = performance.now(); await fetch(`http://localhost:${PORT}/ready`).then((r) => r.text()); page.push(performance.now() - t); await wait(100); } })();
/** Within ten seconds, like a busy moment and not like one packet. */
const write = async (p: { phone: Phone }, text: string, spreadMs = 10_000) => { await wait(Math.random() * spreadMs); const t = performance.now(); await p.phone.writes(text); webhook.push(performance.now() - t); };

const from = performance.now(), secs = () => ((performance.now() - from) / 1000).toFixed(0);
await Promise.all(people.flatMap((p, i) => [write(p, 'What is the capital of France?'), write(p, `Email friend${i}@load.example that I am running ten minutes late`)]));
log(`${secs()} s: ${PEOPLE * 2} requests from ${PEOPLE} people are in. Accepting one: ${took(webhook)}.`);
const LEFT = "SELECT COUNT(*) n FROM tasks WHERE status IN ('queued','running')";
await until('all requests to be worked on', () => n(LEFT) === 0 && n('SELECT COUNT(*) n FROM tasks') >= PEOPLE * 2, 900_000);
log(`${secs()} s: all worked on, at most ${most} questions to the AI at once.`);
await until('everyone to be asked', () => people.every((p) => p.phone.inbox.some((m) => /should i do this|need your yes/i.test(m.text))), 60_000).catch((e: Error) => log(`  ✘ ${e.message}`));
webhook.length = 0;
await Promise.all(people.map((p) => write(p, 'YES', 5000)));
const mails = () => did.filter((d) => d.tool === 'GMAIL_SEND_EMAIL');
await until('all emails to be sent', () => mails().length >= PEOPLE, 60_000).catch((e: Error) => log(`  ✘ ${e.message}: ${mails().length}`));
await wait(3000); // anything sent twice would show up now
going = false; await visits;

const waits = all<{ ms: number }>("SELECT (julianday(updated_at) - julianday(created_at)) * 86400000 ms FROM tasks WHERE prompt LIKE 'What%'").map((r) => r.ms);
const wrong = mails().filter((m) => (m.args as { recipient_email: string }).recipient_email !== `friend${m.user.replace('usr_load_', '')}@load.example`).length;
const twice = mails().length - new Set(mails().map((m) => m.user)).size;
const failed = n("SELECT COUNT(*) n FROM tasks WHERE status = 'failed'"), errors = n('SELECT COUNT(*) n FROM jobs WHERE last_error IS NOT NULL');
log(`${secs()} s: everyone said yes and ${mails().length} of ${PEOPLE} emails went out: ${twice} sent twice, ${wrong} to someone else's contact, ${failed} failed tasks, ${errors} jobs with an error.`);
log(`A plain question, from asking to answered: ${took(waits)}.`);
log(`Accepting a YES: ${took(webhook)}. The health page meanwhile: ${took(page)}. Longest standstill ${Math.round(lag.max / 1e6)} ms.`);
strike();
process.exit(mails().length === PEOPLE && !twice && !wrong && !failed ? 0 : 1);
