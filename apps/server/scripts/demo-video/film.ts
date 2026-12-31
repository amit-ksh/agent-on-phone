/**
 * Step 2 of the demo video: gives the recorded day (capture.ts) voices and pictures.
 * The words on calls are exactly what was said to the real server and what it answered; ElevenLabs speaks them, and the
 * narration. Everything is made in out/, voices are kept so a second run costs nothing.
 *
 *   pnpm --filter @pah/server demo:film            the whole film
 *   pnpm --filter @pah/server demo:film --at 12,40 only pictures at these seconds, to look at
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { chromium } from 'playwright-core';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const OUT = here('./out/'), FPS = 30;
mkdirSync(`${OUT}voice`, { recursive: true });
const KEY = parseEnv(readFileSync(here('../../../../.env'), 'utf8')).ELEVENLABS_API_KEY;
const VOICES = { narrator: 'XrExE9yKIg1WjnnlVkGX', elio: 'cjVigY5qzO86Huf0OWal', sam: 'bIHbv24MWmeRgasZH58o' };
type Who = keyof typeof VOICES;

/* ── What was really said ───────────────────────────────── */

const { story } = JSON.parse(readFileSync(`${OUT}story.json`, 'utf8')) as { story: string[] };
const part = (from: string, to: string) => story.slice(story.indexOf(`# ${from}`), to ? story.indexOf(`# ${to}`) : undefined);
const said = (lines: string[], who: string, like: RegExp) => {
  const l = lines.find((x) => x.trim().startsWith(`${who}: `) && like.test(x));
  if (!l) throw new Error(`nobody said ${like}`);
  return l.trim().slice(who.length + 2).trim();
};
const APP = 'Agent-O-Phone';
const ask = part('ask', 'approve'), yes = part('approve', 'agent'), pay = part('agent', 'chat'), chat = part('chat', '');
const elio = (from: string[], like: RegExp) => ({ who: 'elio' as const, text: said(from, APP, like) });
const sam = (from: string[], like: RegExp) => ({ who: 'sam' as const, text: said(from, 'Sam', like) });
const wrote = (like: RegExp) => chat.find((l) => l.includes(' writes: ') && like.test(l))!.split(' writes: ').slice(1).join(' writes: ').replace(/^Elio: /, '').replace(/\s*\[YES\].*$/, '').replace(/ \/ /g, '\n').trim();
const code = /code: (\d{6})/.exec(pay.join('\n'))![1]!;

interface Line { who: Who; text: string; /** How it is spoken, where that differs from how it is written. */ aloud?: string; /** Seconds of quiet before it. */ after?: number }
interface Scene { kind: 'call' | 'screen' | 'chat' | 'how' | 'end' | 'title'; lines: Line[]; ring?: boolean; image?: string; caption?: string; focus?: [number, number, number]; badge?: string; code?: string; hold?: number }
const n = (text: string, aloud?: string): Line => ({ who: 'narrator', text, aloud });
const scenes: Scene[] = [
  { kind: 'call', badge: 'Sam calls', lines: [elio(ask, /What can I do/), sam(ask, /City Dental/), elio(ask, /City Dental/), sam(ask, /milk/), elio(ask, /milk/), sam(ask, /that's all/), elio(ask, /Goodbye/)] },
  { kind: 'title', lines: [n('This is Agent-O-Phone: a phone line for AI agents. You say what you need, hang up, and get on with your day.', 'This is Agent O Phone: a phone line for A.I. agents. You say what you need, hang up, and get on with your day.')] },
  { kind: 'screen', image: 'waiting.png', focus: [0.52, 0.44, 1.12], caption: 'Nothing is sent, booked or paid without a yes', lines: [n('Elio writes the email. And then it stops. Nothing is sent, booked or paid until Sam says yes.')] },
  { kind: 'call', ring: true, badge: 'Elio calls back', lines: [elio(yes, /Have you got/), sam(yes, /go ahead/), elio(yes, /In short/), sam(yes, /Tuesday/), elio(yes, /I changed the text/), sam(yes, /Approve/), elio(yes, /Approved/)] },
  { kind: 'screen', image: 'home.png', focus: [0.72, 0.45, 1.25], caption: 'Every yes is recorded', lines: [n('On a call, only clear words count as a yes, and fixed rules check them. The AI can never approve for you.')] },
  { kind: 'call', ring: true, badge: 'Another agent asks', code, lines: [n('Other agents can ask, too. Here, Claude wants to pay an invoice.'), elio(pay, /Claude wants/), sam(pay, /Approve/), elio(pay, /six-digit/), sam(pay, /\d \d \d/), elio(pay, /Code confirmed/)] },
  { kind: 'chat', lines: [n('Small things stay in WhatsApp. One tap is enough.'), { ...n('A call only comes when it matters.'), after: 1.4 }], hold: 2.4 },
  { kind: 'how', lines: [n('The calls run on Twilio ConversationRelay, and the messages on WhatsApp. Any agent can connect, and every yes is bound to exactly what was read out.')], hold: 0.8 },
  { kind: 'end', lines: [n('Agent-O-Phone. Call it, and say: show me.', 'Agent O Phone. Call it, and say: show me.')], hold: 2.2 },
];
/** Written for eyes; this is for ears. */
const forEars = (t: string) => t.replace(/Agent-O-Phone/g, 'Agent O Phone').replace(/([\w.]+)@([\w]+)\.example/g, (_, a: string, b: string) => `${a} at ${b.replace('citydental', 'city dental')} dot example`)
  .replace(/(\d+)\.00 USD/g, '$1 dollars').replace(/(?<=\d) (?=\d\b)/g, ', ').replace(/\bAI\b/g, 'A.I.').replace(/\n/g, ' ');

/* ── Voices ─────────────────────────────────────────────── */

const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });
async function voice(l: Line): Promise<string> {
  const text = l.aloud ?? forEars(l.text), speed = l.who === 'narrator' ? 1.02 : 1.08;
  const file = `${OUT}voice/${createHash('sha256').update(JSON.stringify([VOICES[l.who], text, speed])).digest('hex').slice(0, 16)}.mp3`;
  if (existsSync(file)) return file;
  if (!KEY) throw new Error('ELEVENLABS_API_KEY is missing in .env');
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICES[l.who]}?output_format=mp3_44100_128`, { method: 'POST', headers: { 'xi-api-key': KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2', voice_settings: { stability: 0.5, similarity_boost: 0.8, style: 0.15, speed } }) });
  if (!r.ok) throw new Error(`ElevenLabs ${r.status}: ${(await r.text()).slice(0, 300)}`);
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  return file;
}
const lengthOf = (f: string) => Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());
/** How loud it is in each picture, 0 to 1, so the waveform moves with the voice. */
function loudness(f: string): number[] {
  const pcm = run('ffmpeg', ['-v', 'error', '-i', f, '-ac', '1', '-ar', '12000', '-f', 's16le', '-']), per = 12000 / FPS, out: number[] = [];
  for (let i = 0; (i + 1) * per * 2 <= pcm.length; i++) { let s = 0; for (let k = 0; k < per; k++) s += (pcm.readInt16LE((i * per + k) * 2) / 32768) ** 2; out.push(Math.min(1, Math.sqrt(s / per) * 5)); }
  return out;
}

const RING_S = 2.2, GAP = 0.32, BETWEEN = 0.55;
interface Cue { who: Who; text: string; from: number; to: number; loud: number[]; file: string }
let t = 0;
const film: (Omit<Scene, 'lines'> & { from: number; to: number; cues: Cue[]; ringUntil: number })[] = [];
for (const s of scenes) {
  const from = t, cues: Cue[] = [];
  t += s.kind === 'call' ? 0.35 : 0.45;
  let ringUntil = 0;
  for (const [i, l] of s.lines.entries()) {
    if (s.ring && !ringUntil && l.who !== 'narrator') { t += RING_S; ringUntil = t; }
    t += l.after ?? 0;
    const file = await voice(l), len = lengthOf(file);
    cues.push({ who: l.who, text: l.text, from: t, to: t + len, loud: loudness(file), file });
    t += len + (i < s.lines.length - 1 ? GAP : 0);
  }
  t += (s.hold ?? 0) + BETWEEN;
  const { lines: _, ...rest } = s;
  film.push({ ...rest, from, to: t, cues, ringUntil });
}
console.log(film.map((s) => `${s.from.toFixed(1).padStart(6)} s  ${s.kind}${s.badge ? ` · ${s.badge}` : ''}`).join('\n'), `\n${t.toFixed(1).padStart(6)} s  end`);
if (t > 178) console.warn('✘ longer than the three minutes that are allowed');

/* ── Pictures ───────────────────────────────────────────── */

writeFileSync(`${OUT}film.js`, `window.FILM = ${JSON.stringify({ scenes: film.map((s) => ({ ...s, cues: s.cues.map(({ file: _, ...c }) => c) })), end: t, chat: { sam: wrote(/Email Priya/), asks: wrote(/Should I do this/), done: wrote(/✓ Email sent to priya/) } })};`);
const browser = await chromium.launch({ channel: 'chrome', args: ['--allow-file-access-from-files'] });
const open = async () => { const p = await browser.newPage({ viewport: { width: 1920, height: 1080 } }); p.on('pageerror', (e) => console.error('✘', e.message)); await p.goto(pathToFileURL(here('./film.html')).href); await p.evaluate('ready()'); return p; };
const at = process.argv.indexOf('--at');
if (at > 0) {
  const p = await open();
  for (const s of process.argv[at + 1]!.split(',')) { await p.evaluate(`show(${Number(s)})`); await p.screenshot({ path: `${OUT}at-${s}.jpg`, type: 'jpeg', quality: 80, scale: 'css' }); }
  await browser.close();
  process.exit(0);
}
const frames = Math.ceil(t * FPS), WORKERS = 6, per = Math.ceil(frames / WORKERS);
/* Each part of the film is drawn and packed side by side, then they are joined. */
await Promise.all(Array.from({ length: WORKERS }, async (_, w) => {
  const p = await open();
  const ff = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-r', String(FPS), '-i', '-', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-threads', '2', `${OUT}part${w}.mp4`], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise<void>((ok, no) => ff.on('close', (c) => (c ? no(new Error(`ffmpeg ${c}`)) : ok())));
  for (let f = w * per; f < Math.min(frames, (w + 1) * per); f++) {
    await p.evaluate(`show(${f / FPS})`);
    if (!ff.stdin.write(await p.screenshot({ type: 'jpeg', quality: 92 }))) await new Promise((r) => ff.stdin.once('drain', r));
  }
  ff.stdin.end();
  await done;
}));
await browser.close();
writeFileSync(`${OUT}parts.txt`, Array.from({ length: WORKERS }, (_, w) => `file 'part${w}.mp4'`).join('\n'));

/* ── Sound ──────────────────────────────────────────────── */

const cues = film.flatMap((s) => s.cues.map((c) => ({ ...c, call: s.kind === 'call' }))), rings = film.filter((s) => s.ringUntil).map((s) => s.ringUntil - RING_S);
const inputs = cues.flatMap((c) => ['-i', c.file]);
const ms = (s: number) => Math.round(s * 1000);
const filters = [
  // Voices on a call sound a little like a phone, the narrator doesn't.
  ...cues.map((c, i) => `[${i}:a]aformat=sample_rates=44100:channel_layouts=stereo,${c.call && c.who !== 'narrator' ? 'highpass=f=180,lowpass=f=6500,' : ''}loudnorm=I=-17:TP=-2,aresample=44100,adelay=${ms(c.from)}:all=1[v${i}]`),
  ...rings.map((r, i) => `aevalsrc='0.10*(sin(2*PI*880*t)+sin(2*PI*1109*t))*exp(-7*mod(t,0.22))*lt(mod(t,1.1),0.66)':s=44100:d=${RING_S - 0.3},aformat=channel_layouts=stereo,adelay=${ms(r)}:all=1[r${i}]`),
  `${cues.map((_, i) => `[v${i}]`).join('')}${rings.map((_, i) => `[r${i}]`).join('')}amix=inputs=${cues.length + rings.length}:normalize=0:duration=longest,apad=whole_dur=${t}[a]`,
].join(';');
run('ffmpeg', ['-y', '-v', 'error', ...inputs, '-filter_complex', filters, '-map', '[a]', '-t', String(t), '-c:a', 'pcm_s16le', `${OUT}sound.wav`]);
run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', `${OUT}parts.txt`, '-i', `${OUT}sound.wav`, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-shortest', `${OUT}agent-o-phone-demo.mp4`]);
/* Captions, for people who watch without sound. */
const stamp = (s: number) => new Date(s * 1000).toISOString().slice(11, 23).replace('.', ',');
writeFileSync(`${OUT}agent-o-phone-demo.srt`, cues.map((c, i) => `${i + 1}\n${stamp(c.from)} --> ${stamp(c.to)}\n${c.who === 'narrator' ? '' : `${c.who === 'elio' ? 'Elio' : 'Sam'}: `}${c.text.replace(/\n/g, ' ')}\n`).join('\n'));
console.log(`${OUT}agent-o-phone-demo.mp4`);
