// Step 1 of the film: Sam's voice notes and the narration, by ElevenLabs. Kept in out/voice, so a second run costs nothing.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const KEY = parseEnv(readFileSync(here('../../../../.env'), 'utf8')).ELEVENLABS_API_KEY;
const SAM = 'bIHbv24MWmeRgasZH58o', NARRATOR = 'XrExE9yKIg1WjnnlVkGX';
export const LINES = {
  plumber: [SAM, 'Note to self. The plumber said the leak is behind the washing machine, and he can come back on Thursday.'],
  kitchen: [SAM, 'Email Priya, at priya at acme dot example, that the kitchen is ready. And add milk to my shopping list.'],
  gas: [SAM, 'कल सुबह नौ बजे याद दिलाना कि गैस वाले को फ़ोन करना है।'],
  ask: [SAM, 'What did the plumber say about the leak?'],
  n1: [NARRATOR, 'This is Say-So. You leave a voice note, and your agent gets it done.'],
  n2: [NARRATOR, 'But it can only prepare. Before anything leaves, Elio asks for a yes. On WhatsApp, or on a call.'],
  n3: [NARRATOR, 'Now it is sent. With a signed receipt, filed in Box.'],
  n4: [NARRATOR, 'Hindi works too. And it remembers.'],
  n5: [NARRATOR, 'Two locks, and you hold both. The agent has no keys: Fly keeps them in Sprites connectors. And it has no say: that is always yours.'],
  n6: [NARRATOR, 'Say-So. Say it, and it is done. On your say-so.'],
};
for (const [name, [voice, text]] of Object.entries(LINES)) {
  const file = here(`./out/voice/${name}.mp3`);
  if (existsSync(file)) continue;
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, { method: 'POST', headers: { 'xi-api-key': KEY, 'content-type': 'application/json' }, body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2', voice_settings: { stability: 0.5, similarity_boost: 0.8, style: 0.15, speed: 1.04 } }) });
  if (!r.ok) throw new Error(`ElevenLabs ${r.status}: ${(await r.text()).slice(0, 200)}`);
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}
console.log(Object.keys(LINES).length, 'voices');
