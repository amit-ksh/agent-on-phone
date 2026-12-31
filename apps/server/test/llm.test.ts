import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
// Routes are read from env when the config module loads, so set them first.
process.env.LLM_SMART = 'flaky:model-a';
process.env.LLM_FAST = 'mock:any';
process.env.LLM_FALLBACK = 'steady:model-b';

const { chat, chatJson, parseRoute, parseJsonObject, registerProvider, describeLlm, streamText } = await import('../src/llm/index.ts');
const { toAnthropic } = await import('../src/llm/providers/anthropic.ts');
const { toOpenAi } = await import('../src/llm/providers/openai-compatible.ts');
const { LlmError } = await import('../src/llm/types.ts');
type Msg = import('../src/llm/types.ts').Msg;
type LlmProvider = import('../src/llm/types.ts').LlmProvider;

const convo: Msg[] = [
  { role: 'system', content: 'You are Agent-O-Phone.' },
  { role: 'user', content: 'Find the invoice and email Priya.' },
  { role: 'assistant', content: 'Looking.', toolCalls: [{ id: 't1', name: 'search_web', args: { query: 'invoice' } }, { id: 't2', name: 'read_page', args: { url: 'https://x.test' } }] },
  { role: 'tool', toolCallId: 't1', name: 'search_web', content: '[]' },
  { role: 'tool', toolCallId: 't2', name: 'read_page', content: 'page', isError: true },
];

test('routes parse as provider:model, and models may contain colons', () => {
  assert.deepEqual(parseRoute('anthropic:claude-opus-5-5'), { provider: 'anthropic', model: 'claude-opus-5-5' });
  assert.deepEqual(parseRoute('ollama:llama3.1:8b'), { provider: 'ollama', model: 'llama3.1:8b' });
  assert.equal(parseRoute(undefined), undefined);
  assert.throws(() => parseRoute('claude-opus-5-5'));
  assert.deepEqual(describeLlm(), { fast: 'mock:any', smart: 'flaky:model-a', fallback: 'steady:model-b' });
});

test('Anthropic conversion: system goes top-level, parallel tool results share one user turn', () => {
  const { system, turns } = toAnthropic(convo, 'anthropic');
  assert.equal(system, 'You are Agent-O-Phone.');
  assert.deepEqual(turns.map((t) => t.role), ['user', 'assistant', 'user']);
  const assistant = turns[1]!.content as Array<{ type: string }>;
  assert.deepEqual(assistant.map((b) => b.type), ['text', 'tool_use', 'tool_use']);
  const results = turns[2]!.content as Array<{ type: string; tool_use_id: string; is_error?: boolean }>;
  assert.deepEqual(results.map((b) => b.tool_use_id), ['t1', 't2']);
  assert.equal(results[1]!.is_error, true);
});

test('Anthropic conversion replays its own native turn unchanged, and rebuilds turns from other providers', () => {
  const native = [{ type: 'thinking', thinking: '', signature: 'sig' }, { type: 'text', text: 'hi' }];
  const msgs: Msg[] = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'hi', native: { provider: 'anthropic', content: native } }];
  assert.equal(toAnthropic(msgs, 'anthropic').turns[1]!.content, native);
  assert.notEqual(toAnthropic(msgs, 'bedrock').turns[1]!.content, native);
});

test('OpenAI-compatible conversion keeps tool calls and results', () => {
  const out = toOpenAi(convo) as Array<Record<string, any>>;
  assert.equal(out[2]!.tool_calls[0].function.name, 'search_web');
  assert.equal(out[2]!.tool_calls[0].function.arguments, '{"query":"invoice"}');
  assert.equal(out[3]!.role, 'tool');
  assert.equal(out[3]!.tool_call_id, 't1');
});

test('JSON replies parse even with fences or chatter', () => {
  assert.deepEqual(parseJsonObject('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonObject('Sure! {"say":"hi"} Hope that helps.'), { say: 'hi' });
  assert.throws(() => parseJsonObject('no json here'));
});

test('a retryable failure falls back once; a non-retryable one does not', async () => {
  let flakyMode: 'retryable' | 'fatal' = 'retryable';
  const flaky: LlmProvider = {
    name: 'flaky',
    async chat() { throw new LlmError('boom', 'flaky', flakyMode === 'retryable'); },
    async *stream() { throw new LlmError('boom', 'flaky', true); },
  };
  const steady: LlmProvider = {
    name: 'steady',
    async chat(model) { return { text: '{"ok":true}', toolCalls: [], stop: 'end', provider: 'steady', model, message: { role: 'assistant', content: '{"ok":true}' } }; },
    async *stream() { yield 'from '; yield 'steady'; },
  };
  registerProvider(flaky); registerProvider(steady);

  const r = await chat('smart', [{ role: 'user', content: 'hi' }]);
  assert.equal(r.provider, 'steady');
  assert.equal(r.model, 'model-b');
  assert.deepEqual(await chatJson('smart', [{ role: 'user', content: 'hi' }]), { ok: true });

  let streamed = '';
  for await (const t of streamText('smart', [{ role: 'user', content: 'hi' }])) streamed += t;
  assert.equal(streamed, 'from steady');

  flakyMode = 'fatal';
  await assert.rejects(chat('smart', [{ role: 'user', content: 'hi' }]), /boom/);
});

test('the mock provider finishes agent loops offline', async () => {
  const r = await chat('fast', [{ role: 'user', content: 'do it' }], { tools: [{ name: 'finish', description: 'done', parameters: { type: 'object', properties: {} } }] });
  assert.equal(r.toolCalls[0]?.name, 'finish');
  assert.equal(r.stop, 'tool_use');
});
