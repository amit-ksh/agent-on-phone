/**
 * Step 3: the film. The real page is opened here with what the agent did in record.mjs, and used with a pointer; a bar
 * below says what is said. Pictures are taken one by one, so it is as smooth as it should be, however slow the computer.
 *   cd apps/server && pnpm exec tsx ../say-so/scripts/film/film.ts          the film, in scripts/film/out
 *   … film.ts look                                                          one picture for each second, to look at
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Note } from '../../src/db.ts';

const { chromium } = createRequire(new URL('../../../server/package.json', import.meta.url))('playwright-core') as typeof import('playwright-core');
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url)), OUT = here('./out/'), LOOK = process.argv.includes('look'), FPS = LOOK ? 1 : 30;
interface Recorded { states: { ms: number; note: Note }[]; answer: string }
const rec = (JSON.parse(readFileSync(`${OUT}record.json`, 'utf8')) as { notes: Record<string, Recorded> }).notes, LINES = JSON.parse(readFileSync(here('./lines.json'), 'utf8')) as Record<string, string>;

/* ── The real server, with every service "on" ── */
const ALL = ['deepgram', 'fireworks', 'custom_api', 'pinecone', 'box', 'tigris', 'agentmail', 'sentry'], SECRET = 'f'.repeat(40), GATE = 8981, PORT = 8982, SITE = `http://localhost:${PORT}`;
createServer((q, r) => { r.writeHead(200, { 'content-type': 'application/json' }).end(q.url === '/list' ? JSON.stringify({ connections: ALL.map((p) => ({ provider: p, display_name: p === 'custom_api' ? 'Agent-O-Phone' : p, gateway_base_url: `http://localhost:${GATE}/x` })) }) : '{"inbox_id":"say-so@agentmail.to","messages":[]}'); }).listen(GATE);
Object.assign(process.env, { GATEWAY: `http://localhost:${GATE}`, DATA_DIR: mkdtempSync(join(tmpdir(), 'say-so-film-')), APP_SECRET: SECRET, OWNER_PHONE: '+919876543210', OWNER_NAME: 'Sam' });
const { server } = await import('../../src/server.ts');
await new Promise<void>((r) => server.listen(PORT, r));

const browser = await chromium.launch({ channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, timezoneId: 'Asia/Kolkata', locale: 'en-US', reducedMotion: 'reduce' });
const until = String(Date.now() + 1e8 + 4e8);
await context.addCookies([{ name: 'say_so', value: `${until}.${createHmac('sha256', SECRET).update(`session:${until}`).digest('base64url')}`, url: SITE }]);
await context.route(`${SITE}/**`, async (route) => {
  const u = new URL(route.request().url());
  if (u.pathname === '/film') return route.fulfill({ contentType: 'text/html', body: readFileSync(here('./film.html'), 'utf8') });
  if (u.pathname === '/api/hello' && u.search) return route.fulfill({ json: { signedIn: false, name: '', connected: ['deepgram', 'fireworks', 'agent-o-phone', 'pinecone', 'box', 'tigris', 'agentmail', 'sentry'], shown: [] } });
  if (u.pathname === '/api/code') return route.fulfill({ json: { ok: true } });
  if (u.pathname === '/api/live') return route.abort();
  if (/receipt$/.test(u.pathname)) return route.fulfill({ json: { receipts: [{ what: 'Email to priya@home.example: "Kitchen is ready"', hash: 'sha256:9f2c41d07be8…', receipt: 'eyJhbGciOiJFUzI1NiIsImtpZCI6IjEifQ.eyJzdWIiOiJzYW0iLCJhcHByb3ZlZF92aWEiOlsid2hhdHNhcHAiXX0.K7mZ…' }] } });
  const r = await route.fetch(), headers = r.headers(); delete headers['x-frame-options']; delete headers['content-security-policy'];
  if (u.pathname === '/app.js') return route.fulfill({ headers, body: `${(await r.text()).replace("await api('/api/hello')", "await api('/api/hello' + location.search)")}\nwindow.film = { S, draw, hello };` });
  return route.fulfill({ response: r, headers });
});
const page = await context.newPage();
page.on('pageerror', (e) => console.error('✘', e.message));
await page.clock.setFixedTime(new Date('2027-01-01T10:20:00+05:30'));
await page.goto(`${SITE}/film`);
const front = page.frame('front')!, app = page.frame('app')!;
await front.waitForFunction('window.film'); await app.waitForFunction('window.film');
await page.evaluate('ready()');

/* ── The camera ── */
let t = 0, shots = 0;
const cues: { file: string; at: number; gain?: number }[] = [], captions: { from: number; to: number; text: string }[] = [];
const pictures = `${OUT}film.mp4`, ff = LOOK ? null : spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-r', String(FPS), '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', pictures], { stdio: ['pipe', 'inherit', 'inherit'] });
const clamp = (x: number) => Math.min(1, Math.max(0, x)), ease = (x: number) => { x = clamp(x); return x * x * (3 - 2 * x); };
async function roll(seconds: number, each?: (part: number, at: number) => unknown) {
  const n = Math.max(1, Math.round(seconds * FPS)), from = t;
  for (let i = 0; i < n; i++) {
    const at = (i + 1) / FPS;
    await each?.(clamp(at / seconds), at);
    const image = await page.screenshot({ type: 'jpeg', quality: LOOK ? 70 : 93, ...(LOOK ? { path: `${OUT}look-${String(shots).padStart(3, '0')}.jpg` } : {}) });
    if (ff && !ff.stdin.write(image)) await new Promise((r) => ff.stdin.once('drain', r));
    shots++;
  }
  t = from + n / FPS;
}
const length = (f: string) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());
const loud = (f: string) => { const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-ac', '1', '-ar', '12000', '-f', 's16le', '-'], { maxBuffer: 1 << 28 }), out: number[] = []; for (let i = 0; (i + 400) * 2 <= pcm.length; i += 400) { let s = 0; for (let k = 0; k < 400; k++) s += (pcm.readInt16LE((i + k) * 2) / 32768) ** 2; out.push(Math.min(1, Math.sqrt(s / 400) * 5)); } return out; };
const caption = (text: string, who = '') => page.evaluate(([a, b]) => (window as never as { caption(a: string, b: string): void }).caption(a!, b!), [text, who]);
/** Something is said: its length is the least a scene lasts. */
async function say(file: string, text: string, who = ''): Promise<number> { const d = length(file); cues.push({ file, at: t }); captions.push({ from: t, to: t + d, text: who ? `${who}: ${text}` : text }); await caption(text, who); return d; }
const narrate = (name: string) => say(`${OUT}narration/${name}.mp3`, LINES[name]!);

let mouse = { x: 960, y: 620 };
const point = (x: number, y: number, down = false) => { mouse = { x, y }; return page.evaluate(([a, b, c]) => (window as never as { point(a: number, b: number, c: boolean): void }).point(a as number, b as number, c as boolean), [x, y, down] as const); };
/** The pointer goes to something on the page and presses it. */
async function press(target: import('playwright-core').Locator, seconds = 0.8, click = true) {
  await target.scrollIntoViewIfNeeded();
  const b = (await target.boundingBox())!, from = mouse, to = { x: b.x + Math.min(b.width / 2, 190), y: b.y + b.height / 2 };
  await roll(seconds, (p) => point(from.x + (to.x - from.x) * ease(p), from.y + (to.y - from.y) * ease(p)));
  if (!click) return;
  await point(to.x, to.y, true); await roll(0.1); await point(to.x, to.y); await target.evaluate((e) => (e as HTMLElement).click()); await page.waitForTimeout(60);
}
const typeIn = async (target: import('playwright-core').Locator, text: string, seconds: number) => { await target.focus(); await roll(seconds, (p) => target.evaluate((e, v) => { (e as HTMLInputElement).value = v; }, text.slice(0, Math.ceil(text.length * p)))); };
const shows = (which: 'front' | 'app' | 'phone' | 'how' | 'end') => page.evaluate((w) => (window as never as { shows(w: string): void }).shows(w), which);

/* ── The page's notes ── */
const NOW = Date.parse('2027-01-01T10:20:00+05:30');
let minutes = 0;
const put = (n: Note, open = true) => app.evaluate(([note, show]) => { const f = (window as never as { film: { S: { notes: Map<string, object>; open?: Set<string>; rec: unknown }; draw(): void } }).film, x = note as Note; f.S.notes.set(x.id, { ...x, canSay: x.language === 'en', asked: x.asked.map((a) => ({ ...a, hasReceipt: !!a.receipt })) }); (f.S.open ??= new Set())[show ? 'add' : 'delete'](x.id); f.draw(); }, [n, open] as const);
const dated = (n: Note, before: Note['asked'][number]['state'] | null = null): Note => ({ ...n, at: new Date(NOW - minutes * 60_000 + 1000).toISOString(), steps: n.steps.map((s) => ({ ...s, at: new Date(NOW).toISOString() })), ...(before ? { asked: n.asked.map((a) => (a.kind === 'approval' ? { ...a, state: before, receipt: undefined } : a)) } : {}) });
const top = async (sel: string, seconds: number) => { const y = await app.evaluate((s) => (document.querySelector(s)?.getBoundingClientRect().top ?? 90) + scrollY - 84, sel), from = await app.evaluate(() => scrollY); await roll(seconds, (p) => app.evaluate((v) => scrollTo(0, v), from + (y - from) * ease(p))); };

/** Talks into the page: the button listens, and moves with the voice. */
async function talk(name: string, words: string) {
  const rec_ = app.locator('#rec'); await app.evaluate(() => scrollTo(0, 0));
  await press(rec_, 0.7, false);
  const file = `${OUT}voice/${name}.mp3`, wave = loud(file), d = await say(file, `“${words}”`, 'Sam');
  await roll(d + 0.25, (_, at) => app.evaluate(([l, s]) => { const b = document.getElementById('rec')!; b.setAttribute('aria-pressed', 'true'); b.style.setProperty('--loud', String(l)); document.getElementById('rec-title')!.textContent = `Listening… 0:0${s}`; document.getElementById('rec-hint')!.textContent = 'Tap again when you are done.'; }, [wave[Math.floor(at * 30)] ?? 0, Math.floor(at)] as const));
  await point(mouse.x, mouse.y, true); await roll(0.1); await point(mouse.x, mouse.y);
  await app.evaluate(() => (window as never as { film: { draw(): void } }).film.draw());
}
/** What the agent did, as fast as it did it, or `faster`, which is then said. */
async function works(name: string, o: { upTo?: (n: Note) => boolean; faster?: number; before?: 'waiting' } = {}) {
  const all = rec[name]!.states, last = all.findIndex((s) => o.upTo?.(s.note)), use = last < 0 ? all : all.slice(0, last + 1), total = use.at(-1)!.ms / 1000, speed = o.faster ?? 1;
  if (speed > 1) await page.evaluate(([a, b]) => (window as never as { badge(s: string): void }).badge(`Sped up ${a}×. It took ${b} s`), [speed, Math.round(total)] as const);
  let shown = -1; const from = t;
  await roll(total / speed + 0.2, async (_, at) => { let k = shown; while (k + 1 < use.length && use[k + 1]!.ms / 1000 / speed <= at) k++; if (k !== shown) { shown = k; await put(dated(use[k]!.note, o.before)); } if (at < 0.1 || t === from) await app.evaluate(() => scrollTo(0, 330)); });
  await put(dated(use.at(-1)!.note, o.before));
  await page.evaluate(() => (window as never as { badge(s: string): void }).badge(''));
}

/* ── The film ── */
const first = dated(rec.plumber!.states.at(-1)!.note); minutes = 60 * 26; await put({ ...dated(rec.plumber!.states.at(-1)!.note) }, false); minutes = 0; void first;

await shows('front'); await point(1500, 700);
let d = await narrate('land'); await roll(d + 0.5, (p) => front.evaluate((v) => scrollTo(0, v), 520 * ease((p - 0.45) / 0.55)));
await roll(0.5, (p) => front.evaluate((v) => scrollTo(0, v), 520 * (1 - ease(p))));
d = await narrate('sign'); let from = t;
await press(front.locator('#phone'), 0.6); await typeIn(front.locator('#phone'), '+91 98765 43210', 0.8); await press(front.getByRole('button', { name: 'Send me a code' }), 0.35);
await typeIn(front.locator('#code'), '428613', 0.7); await roll(Math.max(0.4, d + 0.3 - (t - from)));

await shows('app'); await point(1150, 560); await roll(0.6);
await narrate('tap'); await roll(1.0); await talk('kitchen', rec.kitchen!.states.at(-1)!.note.words);
await caption(''); await works('kitchen', { upTo: (n) => n.status === 'waiting', before: 'waiting' });
const kitchen = `#n-${rec.kitchen!.states[0]!.note.id}`;
d = await narrate('work'); await top(kitchen, 0.8); await roll(d - 0.5);
d = await say(`${OUT}voice/answer-kitchen.mp3`, rec.kitchen!.answer, 'Say-So'); await roll(d + 0.4);

d = await narrate('ask'); await shows('phone'); from = t; await roll(0.7, (p) => page.evaluate((v) => (window as never as { slide(v: number): void }).slide(v), ease(p)));
await roll(d - 1.2); await press(page.locator('#yes'), 0.7, false); await point(mouse.x, mouse.y, true); await page.evaluate(() => (window as never as { yes(): void }).yes()); await roll(0.12); await point(mouse.x, mouse.y); await roll(0.9);
await page.evaluate(() => (window as never as { sent(): void }).sent()); await put(dated(rec.kitchen!.states.at(-1)!.note)); await roll(0.8);
await roll(0.5, (p) => page.evaluate((v) => (window as never as { slide(v: number): void }).slide(v), 1 - ease(p)));
await shows('app'); d = await narrate('sent'); from = t; await press(app.locator(`${kitchen} button`, { hasText: 'Signed receipt' }), 0.9); await page.waitForTimeout(150); await top(`${kitchen} .task-steps`, 0.6); await roll(Math.max(1.8, d + 0.9 - (t - from)));

await narrate('hindi'); await app.evaluate(() => scrollTo(0, 0)); await put(dated(rec.kitchen!.states.at(-1)!.note), false); await roll(1.4);
await talk('gas', rec.gas!.states.at(-1)!.note.words); await caption(''); await works('gas', { faster: 3 }); await top(`#n-${rec.gas!.states[0]!.note.id}`, 0.5); await caption('“Remind me tomorrow at nine to phone the gas man.” Elio has set the reminder.'); await roll(3);

await narrate('remember'); await put(dated(rec.gas!.states.at(-1)!.note), false); await app.evaluate(() => scrollTo(0, 0)); await roll(1.4);
await talk('ask', rec.ask!.states.at(-1)!.note.words); await caption(''); await works('ask', { upTo: (n) => n.status === 'done' }); await top(`#n-${rec.ask!.states[0]!.note.id}`, 0.4);
d = await say(`${OUT}voice/answer-ask.mp3`, rec.ask!.answer, 'Say-So'); await roll(d + 0.4);

await app.evaluate(() => scrollTo(0, 0)); d = await narrate('keys'); from = t; await press(app.locator('#nav a', { hasText: 'Services' }), 0.7); await app.waitForFunction(() => /services/.test(location.hash)); await page.waitForTimeout(80); await roll(d + 0.6 - (t - from));
d = await narrate('locks'); await shows('how'); await roll(d + 0.9, (_, at) => page.evaluate((v) => (window as never as { how(v: number): void }).how(v), at));
d = await narrate('end'); await shows('end'); await roll(d + 1.8, (_, at) => page.evaluate((v) => (window as never as { end(v: number): void }).end(v), at));
console.log(`${t.toFixed(1)} s, ${shots} pictures`);
await browser.close();
if (LOOK) process.exit(0);

/* ── Sound, and together ── */
await new Promise<void>((r) => { ff!.on('close', () => r()); ff!.stdin.end(); });
const ms = (s: number) => Math.round(s * 1000);
execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', pictures, ...cues.flatMap((c) => ['-i', c.file]), '-filter_complex', `${cues.map((c, i) => `[${i + 1}:a]aformat=sample_rates=44100:channel_layouts=stereo,loudnorm=I=-16:TP=-2,aresample=44100,adelay=${ms(c.at)}:all=1[a${i}]`).join(';')};${cues.map((_, i) => `[a${i}]`).join('')}amix=inputs=${cues.length}:normalize=0:duration=longest,apad=whole_dur=${t}[a]`, '-map', '0:v', '-map', '[a]', '-t', String(t), '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', `${OUT}say-so-demo.mp4`]);
const stamp = (s: number) => new Date(s * 1000).toISOString().slice(11, 23).replace('.', ',');
writeFileSync(`${OUT}say-so-demo.srt`, captions.map((c, i) => `${i + 1}\n${stamp(c.from)} --> ${stamp(c.to)}\n${c.text}\n`).join('\n'));
rmSync(pictures);
console.log(`${OUT}say-so-demo.mp4`);
process.exit(0);
