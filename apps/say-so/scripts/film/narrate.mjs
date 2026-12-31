// On the Sprite: the narration, spoken by Deepgram through its connector.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const c = (await (await fetch('http://sprite.internal/v1/gateway/list')).json()).connections.find((x) => x.provider === 'deepgram').gateway_base_url;
const VOICE = process.argv[2] ?? 'aura-2-athena-en', D = '/tmp/film/narration'; mkdirSync(D, { recursive: true });
for (const [name, text] of Object.entries(JSON.parse(readFileSync('/tmp/film/lines.json', 'utf8')))) {
  const mark = `${D}/${name}.${createHash('sha256').update(VOICE + text).digest('hex').slice(0, 8)}`; if (existsSync(mark)) continue;
  const r = await fetch(`${c}/v1/speak?model=${VOICE}&encoding=mp3`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) });
  if (!r.ok) throw new Error(`${VOICE} ${r.status} ${(await r.text()).slice(0, 150)}`);
  writeFileSync(`${D}/${name}.mp3`, Buffer.from(await r.arrayBuffer())); writeFileSync(mark, '');
}
console.log('narrated by', VOICE);
