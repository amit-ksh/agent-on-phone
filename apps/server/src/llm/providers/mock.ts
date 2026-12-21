import type { ChatResult, LlmProvider } from '../types.ts';

/**
 * Offline provider for tests and demos without keys. With tools it calls `finish`; in JSON mode it returns `{}`.
 * Pass `script` to return fixed results in order.
 */
export function mockProvider(name = 'mock', script: Array<Partial<ChatResult>> = []): LlmProvider {
  let i = 0;
  return {
    name,
    async chat(model, _messages, o) {
      const s = script[i++] ?? {};
      const toolCalls = s.toolCalls ?? (o.tools?.some((t) => t.name === 'finish') ? [{ id: `call_${i}`, name: 'finish', args: { spoken: 'Done (mock).', details: '' } }] : []);
      const text = s.text ?? (o.json ? '{}' : 'OK');
      return {
        text, toolCalls, stop: s.stop ?? (toolCalls.length ? 'tool_use' : 'end'), provider: name, model,
        message: { role: 'assistant', content: text, ...(toolCalls.length ? { toolCalls } : {}) },
      };
    },
    async *stream() { yield 'OK'; },
  };
}
