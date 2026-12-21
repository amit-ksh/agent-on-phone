import Anthropic from '@anthropic-ai/sdk';
import type { ChatOptions, ChatResult, LlmProvider, Msg, StopReason, ToolCall, ToolDef } from '../types.ts';
import { LlmError } from '../types.ts';

type BetaMessages = Anthropic['beta']['messages'];
type Param = Anthropic.Beta.Messages.BetaMessageParam;
type Block = Anthropic.Beta.Messages.BetaContentBlockParam;
type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

/** Models that accept server-side refusal fallbacks (`fallbacks: "default"`). */
const FALLBACK_MODELS = /^claude-(opus-5|opus-5-5|fable-5|fable-5-1|fable-5-2|sonnet-5-5)$/;
const JSON_RULE = 'Reply with exactly one JSON object and nothing else: no prose, no code fences.';

/**
 * Claude through the Messages API, either first-party (`@anthropic-ai/sdk`) or Claude on Amazon Bedrock
 * (`AnthropicBedrockMantle`, same request shape). Current Claude models choose their own reasoning depth
 * (adaptive thinking is on by default); depth is steered with `effort`, never with temperature.
 */
export function anthropicProvider(opts: { name: string; messages: BetaMessages; serverFallbacks: boolean }): LlmProvider {
  const params = (model: string, messages: Msg[], o: ChatOptions) => {
    const { system, turns } = toAnthropic(messages, opts.name);
    const fallbacks = opts.serverFallbacks && FALLBACK_MODELS.test(model);
    return {
      model,
      // A ceiling, not a target: thinking shares this budget, so leave room.
      max_tokens: Math.max(o.maxTokens ?? 0, 16_000),
      ...(system || o.json ? { system: [system, o.json ? JSON_RULE : ''].filter(Boolean).join('\n\n') } : {}),
      messages: turns,
      ...(o.tools?.length ? { tools: o.tools.map(toAnthropicTool) } : {}),
      ...(o.effort ? { output_config: { effort: o.effort } } : {}),
      // On a safety decline, the API re-runs the request on a suitable fallback model inside the same call.
      ...(fallbacks ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    };
  };

  return {
    name: opts.name,
    async chat(model, messages, o) {
      try {
        const res = await opts.messages.create(params(model, messages, o), { timeout: o.timeoutMs, signal: o.signal });
        return fromAnthropic(opts.name, model, res);
      } catch (e) { throw wrap(opts.name, e); }
    },
    async *stream(model, messages, o) {
      try {
        const stream = opts.messages.stream(params(model, messages, o), { timeout: o.timeoutMs, signal: o.signal });
        for await (const event of stream) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield event.delta.text;
        }
      } catch (e) { throw wrap(opts.name, e); }
    },
  };
}

/** Neutral messages → Messages API: system text goes top-level; tool results become user turns of tool_result blocks. */
export function toAnthropic(messages: Msg[], provider: string): { system: string; turns: Param[] } {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns: Param[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') { turns.push({ role: 'user', content: m.content }); continue; }
    if (m.role === 'assistant') {
      // Replay this provider's own turn unchanged (keeps thinking blocks valid); rebuild turns from other providers.
      if (m.native?.provider === provider) { turns.push({ role: 'assistant', content: m.native.content as Block[] }); continue; }
      const blocks: Block[] = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const c of m.toolCalls ?? []) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args });
      turns.push({ role: 'assistant', content: blocks.length ? blocks : [{ type: 'text', text: '…' }] });
      continue;
    }
    // All results for one assistant turn travel together in a single user message.
    const result: ToolResult = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content, ...(m.isError ? { is_error: true } : {}) };
    const last = turns[turns.length - 1];
    if (last?.role === 'user' && Array.isArray(last.content) && last.content.length && last.content.every((b) => b.type === 'tool_result')) (last.content as Block[]).push(result);
    else turns.push({ role: 'user', content: [result] });
  }
  return { system, turns };
}

const toAnthropicTool = (t: ToolDef): Anthropic.Beta.Messages.BetaTool => ({ name: t.name, description: t.description, input_schema: { type: 'object', ...t.parameters } as Anthropic.Beta.Messages.BetaTool.InputSchema });

function fromAnthropic(provider: string, requested: string, res: Anthropic.Beta.Messages.BetaMessage): ChatResult {
  let text = '';
  const toolCalls: ToolCall[] = [];
  for (const b of res.content) {
    if (b.type === 'text') text += b.text;
    else if (b.type === 'tool_use') toolCalls.push({ id: b.id, name: b.name, args: (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown> });
  }
  const r = res.stop_reason;
  const stop: StopReason = r === 'tool_use' ? 'tool_use' : r === 'end_turn' || r === 'stop_sequence' ? 'end' : r === 'max_tokens' ? 'max_tokens' : r === 'refusal' ? 'refusal' : 'other';
  // Read text only when it isn't a refusal; a refused turn carries no usable answer.
  if (stop === 'refusal') text = '';
  return {
    text, toolCalls, stop, provider, model: res.model ?? requested,
    message: { role: 'assistant', content: text, ...(toolCalls.length ? { toolCalls } : {}), native: { provider, content: res.content } },
    usage: { input: res.usage.input_tokens, output: res.usage.output_tokens },
  };
}

function wrap(provider: string, e: unknown): LlmError {
  if (e instanceof LlmError) return e;
  if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.InternalServerError || e instanceof Anthropic.APIConnectionError) {
    return new LlmError(`${provider}: ${e.message}`, provider, true, e);
  }
  if (e instanceof Anthropic.APIError) {
    const s = e.status;
    return new LlmError(`${provider}: ${s ?? ''} ${e.message}`, provider, s === undefined || s === 408 || s === 409 || s === 429 || s >= 500, e);
  }
  return new LlmError(`${provider}: ${(e as Error).message}`, provider, true, e);
}
