import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config } from '../config.ts';

/**
 * Turns a voice message into text, in whatever language it was spoken.
 *
 * With STT_API_KEY set, it goes to an OpenAI-compatible speech service (Groq, OpenAI, a Whisper server): quick, and good
 * in many languages. Without one, a small Whisper model runs on this computer: private and free, good in English, rough in others.
 */
export interface Heard { text: string; language?: string }
const MAX_BYTES = 16 * 1024 * 1024;

export const speechService = () => (config.STT_API_KEY ? 'hosted' : 'local');

async function hosted(bytes: Uint8Array, mime: string): Promise<Heard> {
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(bytes)], { type: mime }), mime.includes('ogg') ? 'voice.ogg' : mime.includes('mp4') ? 'voice.m4a' : 'voice.mp3');
  form.set('model', config.STT_MODEL);
  form.set('response_format', 'verbose_json');
  const r = await fetch(`${config.STT_BASE_URL.replace(/\/$/, '')}/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${config.STT_API_KEY}` }, body: form, signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`speech service answered ${r.status}`);
  const j = await r.json() as { text?: string; language?: string };
  return { text: (j.text ?? '').trim(), language: j.language };
}

const IDLE_MS = 2 * 60_000;
let worker: ChildProcess | undefined;
let idle: NodeJS.Timeout | undefined;
let queue: Promise<unknown> = Promise.resolve();
const stop = () => { worker?.kill(); worker = undefined; };

/** The model needs over 1 GB, so it lives in its own process that ends when it hasn't been used for a while. */
function local(bytes: Uint8Array, mime: string): Promise<Heard> {
  if (!/ogg|opus/.test(mime)) return Promise.reject(new Error('only WhatsApp voice messages can be read without a speech service'));
  const turn = queue.then(() => new Promise<Heard>((done, fail) => {
    clearTimeout(idle);
    if (!worker?.connected) worker = fork(fileURLToPath(new URL('./whisper.ts', import.meta.url)), { serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const w = worker;
    const finish = (fn: () => void) => { clearTimeout(limit); w.removeAllListeners(); idle = setTimeout(stop, IDLE_MS); idle.unref(); fn(); };
    const limit = setTimeout(() => { stop(); finish(() => fail(new Error('it took too long'))); }, 4 * 60_000);
    w.once('message', (m) => finish(() => { const r = m as Heard & { error?: string }; if (r.error) fail(new Error(r.error)); else done(r); }));
    w.once('exit', () => { worker = undefined; finish(() => fail(new Error('the speech model stopped'))); });
    w.send({ bytes });
    w.unref(); w.channel?.unref();
  }));
  queue = turn.catch(() => {});
  return turn;
}

let use: ((bytes: Uint8Array, mime: string) => Promise<Heard>) | undefined;
/** Tests replace the speech service. */
export const setTranscriber = (f: typeof use) => { use = f; };

export async function transcribe(bytes: Uint8Array, mime: string): Promise<Heard> {
  if (!bytes.byteLength || bytes.byteLength > MAX_BYTES) throw new Error('empty or too long');
  if (use) return use(bytes, mime);
  if (!config.STT_API_KEY) return local(bytes, mime);
  return hosted(bytes, mime).catch((e) => { console.error('[speech]', (e as Error).message); return local(bytes, mime); });
}
