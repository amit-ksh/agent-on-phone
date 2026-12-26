import OpenAI from 'openai';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';
import type { ChatResult, LlmProvider, Msg, StopReason, ToolCall, ToolDef } from '../types.ts';
import { LlmError } from '../types.ts';

/**
 * Any OpenAI-compatible Chat Completions endpoint: Nebius, OpenAI, Groq, Together, OpenRouter,
 * Fireworks, DeepSeek, Gemini's OpenAI endpoint, Ollama, vLLM, LM Studio...
 */
export function openAiCompatible(opts: { name: string; baseURL?: string; apiKey?: string; extraBody?: Record<string, unknown> }): LlmProvider {
  const client = new OpenAI({ baseURL: opts.baseURL, apiKey: opts.apiKey ?? 'missing', timeout: 60_000, maxRetries: 2 });
  const extra = opts.extraBody ?? {};

  return {
    name: opts.name,
    async chat(model, messages, o) {
      try {
        const res = await client.chat.completions.create({
          model,
          messages: toOpenAi(messages),
          tools: o.tools?.length ? o.tools.map(toOpenAiTool) : undefined,
          max_tokens: o.maxTokens ?? 1000,
          ...(o.temperature !== undefined ? { temperature: o.temperature } : {}),
          ...(o.json ? { response_format: { type: 'json_object' as const } } : {}),
          ...extra,
        }, { timeout: o.timeoutMs, signal: o.signal });
        const choice = res.choices[0];
        const m = choice?.message;
        const toolCalls: ToolCall[] = (m?.tool_calls ?? []).flatMap((c) => c.type === 'function' ? [{ id: c.id, name: c.function.name, args: parseArgs(c.function.arguments) }] : []);
        const text = m?.content ?? '';
        const stop: StopReason = choice?.finish_reason === 'tool_calls' ? 'tool_use' : choice?.finish_reason === 'length' ? 'max_tokens' : choice?.finish_reason === 'content_filter' ? 'refusal' : choice?.finish_reason === 'stop' ? 'end' : 'other';
        return {
          text, toolCalls, stop, provider: opts.name, model: res.model ?? model,
          message: { role: 'assistant', content: text, ...(toolCalls.length ? { toolCalls } : {}) },
          usage: res.usage ? { input: res.usage.prompt_tokens, output: res.usage.completion_tokens } : undefined,
        } satisfies ChatResult;
      } catch (e) { throw wrap(opts.name, e); }
    },
    async *stream(model, messages, o) {
      try {
        const stream = await client.chat.completions.create({
          model, messages: toOpenAi(messages), stream: true, max_tokens: o.maxTokens ?? 400,
          ...(o.temperature !== undefined ? { temperature: o.temperature } : {}), ...(o.json ? { response_format: { type: 'json_object' as const } } : {}), ...extra,
        }, { timeout: o.timeoutMs, signal: o.signal });
        for await (const chunk of stream) {
          const t = chunk.choices[0]?.delta?.content;
          if (t) yield t;
        }
      } catch (e) { throw wrap(opts.name, e); }
    },
  };
}

export function toOpenAi(messages: Msg[]): ChatCompletionMessageParam[] {
  return messages.map((m): ChatCompletionMessageParam => {
    switch (m.role) {
      case 'system': return { role: 'system', content: m.content };
      case 'user': return { role: 'user', content: m.content };
      case 'tool': return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
      case 'assistant': return {
        role: 'assistant',
        content: m.content || null,
        ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}),
      };
    }
  });
}

const toOpenAiTool = (t: ToolDef): ChatCompletionTool => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } });

/** Tool arguments arrive as a JSON string; a broken one becomes an empty object the tool will reject. */
function parseArgs(s: string | undefined): Record<string, unknown> {
  try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}

function wrap(provider: string, e: unknown): LlmError {
  if (e instanceof LlmError) return e;
  if (e instanceof OpenAI.APIError) {
    const retryable = e.status === undefined || e.status === 408 || e.status === 409 || e.status === 429 || e.status >= 500;
    return new LlmError(`${provider}: ${e.status ?? 'network'} ${e.message}`, provider, retryable, e);
  }
  return new LlmError(`${provider}: ${(e as Error).message}`, provider, true, e);
}
