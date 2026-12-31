import { existsSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { begin, cleanMime, fileOf, follow, isAudio, lookAt, readMail } from './agent.ts';
import { config } from './config.ts';
import { connectors, has } from './connectors.ts';
import { get, list, onChange, save, type Note } from './db.ts';
import { canSay, ifThere, mail, sayAnswer, store } from './services.ts';
import { answerTry, MOST_TRY_BYTES, newVisitor, NotNow, sayTry, tryNote, viewTry, visitorOf } from './try.ts';
import { canSignIn, checkCode, cookieFor, isCallback, noCookie, sendCode, signedIn } from './session.ts';

const MOST_BYTES = 20 * 1024 * 1024;
const PAGES: Record<string, [string, string]> = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'], '/mark.svg': ['mark.svg', 'image/svg+xml'], '/ui/ui.css': ['ui/ui.css', 'text/css; charset=utf-8'], '/ui/archivo.woff2': ['ui/archivo.woff2', 'font/woff2'] };
const SAFE = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'" };

class Refused extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
const json = (res: ServerResponse, body: unknown, status = 200, headers: Record<string, string> = {}) => { res.writeHead(status, { ...SAFE, 'content-type': 'application/json', 'cache-control': 'no-store', ...headers }).end(JSON.stringify(body)); };
async function body(req: IncomingMessage, most = 20_000): Promise<Buffer> {
  const parts: Buffer[] = []; let size = 0;
  for await (const p of req) { size += (p as Buffer).length; if (size > most) throw new Refused(413, 'That is too long. Keep a note under 20 MB.'); parts.push(p as Buffer); }
  return Buffer.concat(parts);
}
const read = async (req: IncomingMessage) => { try { return JSON.parse((await body(req)).toString() || '{}') as Record<string, string>; } catch (e) { if (e instanceof Refused) throw e; throw new Refused(400, 'That could not be read.'); } };

/** At most this many a minute from one address, for what works without signing in. */
const hits = new Map<string, number[]>();
function slowDown(req: IncomingMessage, most: number, kind = '') {
  const who = `${kind || req.url?.split('/').slice(1, 3).join('/').split('?')[0]} ${String(req.headers['fly-client-ip'] ?? req.socket.remoteAddress)}`, t = Date.now(), recent = (hits.get(who) ?? []).filter((x) => x > t - 60_000);
  if (recent.length >= most) throw new Refused(429, 'Too many tries. Wait a minute.');
  if (hits.size > 5000) hits.clear();
  hits.set(who, [...recent, t]);
}
/** Without receipts: they are for the owner. */
const view = (n: Note) => ({ ...n, mail: undefined, canSay: canSay(n.language), asked: n.asked.map((a) => ({ ...a, receipt: undefined, hasReceipt: !!a.receipt })) });
/** What a visitor sees of a note the owner put on the front page: no recording, no addresses, no numbers. */
const hide = (s: string) => s.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '•••@•••').replace(/\+?\d[\d ()-]{6,}\d/g, '•••');
const forVisitors = (n: Note) => ({ id: n.id, at: n.at, status: n.status, source: n.source, language: n.language, words: hide(n.words), answer: hide(n.answer), steps: n.steps.map((s) => ({ ...s, text: hide(s.text) })), asked: n.asked.map((a) => ({ kind: a.kind, state: a.state, what: hide(a.what), hasReceipt: !!a.receipt })) });

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x'), path = url.pathname, how = req.method ?? 'GET';
  if (how === 'GET' && PAGES[path]) { const [file, type] = PAGES[path]; return void res.writeHead(200, { ...SAFE, 'content-type': type, 'cache-control': file.endsWith('woff2') ? 'public, max-age=604800' : 'no-cache' }).end(readFileSync(fileURLToPath(new URL(`../public/${file}`, import.meta.url)))); }
  if (path === '/health') return json(res, { ok: true });

  if (path === '/api/hello') { slowDown(req, 60); return json(res, { signedIn: signedIn(req.headers.cookie), name: signedIn(req.headers.cookie) ? config.ownerName : '', connected: [...(await connectors()).keys()], shown: list(200).filter((n) => n.shown).slice(0, 3).map(forVisitors) }); }
  if (how === 'POST' && path === '/api/code') { slowDown(req, 6); const b = await read(req); if (!await canSignIn()) throw new Refused(503, "Agent-O-Phone can't be reached right now, and it sends the code. Try again later."); const p = await sendCode(String(b.phone ?? '').replace(/[^\d+]/g, ''), String(b.via ?? '')); if (p) throw new Refused(429, p); return json(res, { ok: true }); }
  if (how === 'POST' && path === '/api/signin') { slowDown(req, 10); const b = await read(req); const p = await checkCode(String(b.phone ?? '').replace(/[^\d+]/g, ''), String(b.code ?? '')); if (p) throw new Refused(400, p); return json(res, { ok: true }, 200, { 'set-cookie': cookieFor() }); }
  if (how === 'POST' && path === '/api/signout') return json(res, { ok: true }, 200, { 'set-cookie': noCookie });

  // Both only say "look now". Nothing in them is read.
  const hook = /^\/hooks\/elio\/([\w-]+)\/([\w-]+)$/.exec(path);
  if (how === 'POST' && hook) { slowDown(req, 60); req.resume(); const n = isCallback(hook[1]!, hook[2]!) ? get(hook[1]!) : undefined; if (!n) throw new Refused(404, 'Not found'); await lookAt(n); return json(res, { ok: true }); }
  if (how === 'POST' && path === '/webhook/agentmail') { slowDown(req, 60); req.resume(); void readMail(); return json(res, { ok: true }); }

  if (path === '/api/try' || path.startsWith('/api/try/')) return tryIt(req, res, path.slice(9), how);

  if (!path.startsWith('/api/')) throw new Refused(404, 'Not found');
  if (!signedIn(req.headers.cookie)) throw new Refused(401, 'Sign in first.');
  if (how !== 'GET' && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') throw new Refused(403, 'Not from here.');

  if (path === '/api/notes' && how === 'GET') return json(res, { notes: list().map(view), inbox: await ifThere('agentmail', () => mail.inbox()) });
  if (path === '/api/notes' && how === 'POST') {
    const type = cleanMime(req.headers['content-type']);
    if (isAudio(type)) { const bytes = await body(req, MOST_BYTES); if (bytes.length < 500) throw new Refused(400, 'That recording is empty.'); if (!await has('deepgram')) throw new Refused(503, 'Deepgram is not connected, so I can\'t listen.'); return json(res, view(begin({ source: 'voice', audio: { bytes, mime: type } })), 202); }
    const words = String((await read(req)).words ?? '').trim();
    if (!words || words.length > 4000) throw new Refused(400, words ? 'That is too long for one note.' : 'Say or type something first.');
    return json(res, view(begin({ source: 'typed', words })), 202);
  }
  if (path === '/api/live') {
    res.writeHead(200, { ...SAFE, 'content-type': 'text/event-stream', 'cache-control': 'no-store' }).write(': hello\n\n');
    const stop = onChange((n) => res.write(`data: ${JSON.stringify(view(n))}\n\n`)), beat = setInterval(() => res.write(': still here\n\n'), 20_000);
    return void res.on('close', () => { stop(); clearInterval(beat); });
  }
  const m = /^\/api\/notes\/([\w-]+)\/(voice|answer|show|receipt)$/.exec(path), n = m ? get(m[1]!) : undefined;
  if (!n) throw new Refused(404, 'Not found');
  const sound = (bytes: Uint8Array, type: string) => void res.writeHead(200, { ...SAFE, 'content-type': type, 'content-length': String(bytes.length), 'cache-control': 'private, max-age=3600' }).end(bytes);
  switch (m![2]) {
    case 'voice': { if (!n.audio) throw new Refused(404, 'There is no recording.'); const type = { mp3: 'audio/mpeg', m4a: 'audio/mp4' }[n.audio.split('.').at(-1)!] ?? `audio/${n.audio.split('.').at(-1)}`; return sound(existsSync(fileOf(n)) ? readFileSync(fileOf(n)) : await store.get(`voice/${n.audio}`), type); }
    case 'answer': if (!n.answer || !canSay(n.language) || !await has('deepgram')) throw new Refused(404, 'This can\'t be read aloud.'); return sound(await sayAnswer(n.id, n.answer, n.language), 'audio/mpeg');
    case 'show': if (how !== 'POST') throw new Refused(405, 'Not that way.'); n.shown = !n.shown; save(n); return json(res, view(n));
    default: return json(res, { receipts: n.asked.filter((a) => a.receipt).map((a) => ({ what: a.what, hash: a.hash, receipt: a.receipt })) });
  }
}

/** For visitors, in a world where nothing leaves (try.ts). */
async function tryIt(req: IncomingMessage, res: ServerResponse, rest: string, how: string) {
  const known = visitorOf(req.headers.cookie);
  if (!rest && how === 'GET') return json(res, known ? viewTry(known.v) : { left: null, notes: [] });
  if (how === 'POST' && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') throw new Refused(403, 'Not from here.');
  if (!rest && how === 'POST') {
    slowDown(req, 6, 'try');
    const type = cleanMime(req.headers['content-type']), audio = isAudio(type) ? { bytes: await body(req, MOST_TRY_BYTES).catch(() => { throw new Refused(413, 'That is too long for the demo. Keep it under a minute.'); }), mime: type } : undefined;
    const words = audio ? undefined : String((await read(req)).words ?? '').trim();
    if (audio ? audio.bytes.length < 500 : !words) throw new Refused(400, 'Say or type something first.');
    const { v, cookie } = known ? { v: known.v, cookie: '' } : newVisitor();
    const n = tryNote(v, audio ? { audio } : { words });
    return json(res, { id: n.id, ...viewTry(v) }, 202, cookie ? { 'set-cookie': cookie } : {});
  }
  if (!known) throw new Refused(404, 'Not found');
  const m = /^([\w-]+)\/(speak|answer)$/.exec(rest);
  if (m?.[2] === 'answer' && how === 'POST') { const b = await read(req); if (!answerTry(known.v, m[1]!, String(b.id ?? ''), b.yes === ('yes' as string))) throw new Refused(404, 'That was answered already.'); return json(res, viewTry(known.v)); }
  if (m?.[2] === 'speak' && how === 'GET') { slowDown(req, 20, 'speak'); const bytes = await sayTry(known.v, m[1]!); if (!bytes) throw new Refused(404, "This can't be read aloud."); return void res.writeHead(200, { ...SAFE, 'content-type': 'audio/mpeg', 'content-length': String(bytes.length), 'cache-control': 'private, max-age=600' }).end(bytes); }
  throw new Refused(404, 'Not found');
}

export const server = createServer((req, res) => {
  route(req, res).catch((e: Error) => {
    if (e instanceof NotNow) e = new Refused(429, e.message);
    if (!(e instanceof Refused)) console.error(`[web] ${req.method} ${req.url?.split('?')[0]}: ${e.message}`);
    if (res.headersSent) return void res.end();
    json(res, { error: e instanceof Refused ? e.message : 'Something went wrong. Please try again.' }, e instanceof Refused ? e.status : 500);
  });
});
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (config.secret.length < 32) { console.error('APP_SECRET is missing (scripts/deploy.sh makes one)'); process.exit(1); }
  server.listen(config.port, () => console.log(`Say-So on :${config.port}`));
  // A note that a restart cut off never carries on by itself: it might ask for something twice.
  for (const n of list(100)) if (['hearing', 'working'].includes(n.status)) { n.status = 'failed'; n.answer = 'I was interrupted, so I stopped. Please say it again.'; save(n); }
  follow();
  void ifThere('agentmail', readMail);
}
