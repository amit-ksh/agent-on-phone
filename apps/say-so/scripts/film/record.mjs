// Step 2, on the Sprite: the real agent with the real Deepgram, AI and memory. Only Agent-O-Phone is played here, so
// nobody is asked about made-up people. Prints what happened, as JSON.
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
const REAL = 'http://sprite.internal/v1/gateway', D = '/tmp/film';
const real = (await (await fetch(`${REAL}/list`)).json()).connections, KEEP = ['deepgram', 'fireworks', 'pinecone'];
const what = {}; let ids = 0, yes = false;
const g = createServer(async (q, r) => {
  const parts = []; for await (const p of q) parts.push(p); const body = Buffer.concat(parts), json = (x) => r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(x));
  if (q.url === '/list') return json({ connections: [...real.filter((c) => KEEP.includes(c.provider)).map((c) => ({ ...c, gateway_base_url: `http://localhost:8099/${c.provider}`, usage_snippet: '' })), { provider: 'custom_api', display_name: 'Agent-O-Phone', gateway_base_url: 'http://localhost:8099/elio' }] });
  if (q.url === '/elio/v1/approvals') { const id = `apr_${++ids}`; what[id] = JSON.parse(body); return json({ approval_id: id, status: 'pending', action_hash: 'sha256:film' }); }
  if (q.url === '/elio/v1/tasks') { const id = `tsk_${++ids}`; what[id] = JSON.parse(body); return json({ task_id: id }); }
  if (q.url.startsWith('/elio/v1/approvals/')) return json(yes ? { status: 'approved', receipt: 'signed.receipt.here', action_hash: 'sha256:film', execution: { status: 'succeeded' } } : { status: 'pending', receipt: null, execution: null });
  if (q.url.startsWith('/elio/v1/tasks/')) return json({ status: 'done', result: { spoken: /milk/i.test(what[q.url.split('/').at(-1)].prompt) ? 'Milk is on your shopping list.' : 'The reminder is set for tomorrow at 9:00 AM.' } });
  const c = real.find((x) => q.url.startsWith(`/${x.provider}/`)), h = {}; for (const k of ['content-type', 'x-pinecone-api-version']) if (q.headers[k]) h[k] = q.headers[k];
  const x = await fetch(c.gateway_base_url + q.url.slice(c.provider.length + 1), { method: q.method, headers: h, ...(body.length ? { body } : {}) });
  r.writeHead(x.status, { 'content-type': x.headers.get('content-type') ?? 'application/json' }).end(Buffer.from(await x.arrayBuffer()));
}).listen(8099);
Object.assign(process.env, { GATEWAY: 'http://localhost:8099', DATA_DIR: `${D}/data-${Date.now()}`, APP_SECRET: 'f'.repeat(40), OWNER_NAME: 'Sam', PUBLIC_URL: '', TIME_ZONE: 'Asia/Kolkata', PINECONE_INDEX: 'say-so-film' });
const { begin, lookAt } = await import('/home/sprite/say-so/src/agent.ts'); const { get, onChange } = await import('/home/sprite/say-so/src/db.ts'); const { say, canSay } = await import('/home/sprite/say-so/src/services.ts');
const out = { notes: {}, what };
// Said some days ago: her address is found again by Pinecone.
const before = begin({ source: 'typed', words: "Priya's email address is priya@home.example" }); while (get(before.id).status !== 'done') await new Promise((r) => setTimeout(r, 100));
for (const name of ['plumber', 'kitchen', 'gas', 'ask']) {
  const t0 = Date.now(), states = [], stop = onChange((n) => states.push({ ms: Date.now() - t0, note: structuredClone(n) }));
  const n = begin({ source: 'voice', audio: { bytes: new Uint8Array(readFileSync(`${D}/${name}.mp3`)), mime: 'audio/mpeg' } });
  for (let i = 0; i < 300 && !['waiting', 'done', 'failed'].includes(get(n.id).status); i++) await new Promise((r) => setTimeout(r, 100));
  const answer = get(n.id).answer; await new Promise((r) => setTimeout(r, name === 'plumber' ? 9000 : 1500)); // memory takes a moment
  if (get(n.id).status === 'waiting') { yes = true; await lookAt(get(n.id)); await new Promise((r) => setTimeout(r, 500)); }
  stop(); out.notes[name] = { states, answer, spoken: canSay(get(n.id).language) ? Buffer.from(await say(answer, get(n.id).language)).toString('base64') : null };
}
writeFileSync(`${D}/record.json`, JSON.stringify(out)); console.log('recorded'); process.exit(0);
