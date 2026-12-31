// Step 1 of the film: Sam's voice notes, by ElevenLabs. Deepgram narrates (narrate.mjs). Kept in out/voice, so a second run costs nothing.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const KEY = parseEnv(readFileSync(here('../../../../.env'), 'utf8')).ELEVENLABS_API_KEY;
const SAM = 'bIHbv24MWmeRgasZH58o';
export const LINES = {
  plumber: [SAM, 'Note to self. The plumber said the leak is behind the washing machine, and he can come back on Thursday.'],
  kitchen: [SAM, 'Email Priya that the kitchen is ready. And add milk to my shopping list.', 'eleven_flash_v2_5'],
  gas: [SAM, 'कल सुबह नौ बजे याद दिलाना कि गैस वाले को फ़ोन करना है।'],
  ask: [SAM, 'What did the plumber say about the leak?'],
};
for (const [name, [voice, text, model = 'eleven_multilingual_v2']] of Object.entries(LINES)) {
  const file = here(`./out/voice/${name}.mp3`);
  if (existsSync(file)) continue;
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, { method: 'POST', headers: { 'xi-api-key': KEY, 'content-type': 'application/json' }, body: JSON.stringify({ text, model_id: model, voice_settings: { stability: 0.5, similarity_boost: 0.8, style: 0.15, speed: 1.04 } }) });
  if (!r.ok) throw new Error(`ElevenLabs ${r.status}: ${(await r.text()).slice(0, 200)}`);
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}
console.log(Object.keys(LINES).length, 'voices');
