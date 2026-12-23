/** Runs Whisper on this computer, in its own process (see transcribe.ts). The model is downloaded once to data/models. */
import { fileURLToPath } from 'node:url';
import { AutoProcessor, AutoTokenizer, Tensor, WhisperForConditionalGeneration, env } from '@huggingface/transformers';
import { OggOpusDecoder } from 'ogg-opus-decoder';

const MODEL = process.env.STT_LOCAL_MODEL || 'onnx-community/whisper-small';
const RATE = 16_000, WINDOW = 29 * RATE, MAX_SECONDS = 180;
env.cacheDir = fileURLToPath(new URL('../../data/models', import.meta.url));

const loaded = (async () => ({
  processor: await AutoProcessor.from_pretrained(MODEL) as unknown as (audio: Float32Array) => Promise<{ input_features: Tensor }>,
  tokenizer: await AutoTokenizer.from_pretrained(MODEL),
  model: await WhisperForConditionalGeneration.from_pretrained(MODEL, { dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' }, session_options: { intraOpNumThreads: 4 } } as never) as any,
}))();
loaded.catch(() => {});

async function hear(bytes: Uint8Array) {
  const { processor, tokenizer, model } = await loaded;
  const decoder = new OggOpusDecoder({ sampleRate: RATE } as never);
  await decoder.ready;
  const { channelData } = await decoder.decodeFile(bytes);
  decoder.free();
  const audio = channelData[0]!.slice(0, MAX_SECONDS * RATE);
  let language = '', text = '';
  for (let at = 0; at < audio.length; at += WINDOW) {
    const { input_features } = await processor(audio.slice(at, at + WINDOW));
    if (!language) {
      // The first word Whisper would write is the language it hears.
      const ids = Object.entries(model.generation_config.lang_to_id as Record<string, number>);
      const start = new Tensor('int64', BigInt64Array.from([BigInt(model.generation_config.decoder_start_token_id)]), [1, 1]);
      const scores = (await model({ input_features, decoder_input_ids: start })).logits.data as Float32Array;
      language = ids.reduce((a, b) => (scores[b[1]]! > scores[a[1]]! ? b : a))[0].replace(/[<|>]/g, '');
    }
    const out = await model.generate({ input_features, language, task: 'transcribe', max_new_tokens: 220 });
    text += ` ${tokenizer.batch_decode(out, { skip_special_tokens: true })[0]}`;
  }
  return { text: text.replace(/\s+/g, ' ').trim(), language };
}

process.on('message', (m: { bytes: Uint8Array }) => { hear(m.bytes).then((r) => process.send!(r), (e: Error) => process.send!({ error: e.message.slice(0, 200) })); });
process.on('disconnect', () => process.exit(0));
