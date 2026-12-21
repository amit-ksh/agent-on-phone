/**
 * Provider-neutral LLM types. The rest of the server only ever sees these; each provider adapter
 * translates them to and from its own API. Swapping provider or model is configuration only.
 */

export type JsonSchema = Record<string, unknown>;

export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  parameters: JsonSchema;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/** The provider's own form of an assistant turn, replayed unchanged when the same provider sees it again. */
export interface NativeTurn {
  provider: string;
  content: unknown;
}

export type Msg =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[]; native?: NativeTurn }
  | { role: 'tool'; toolCallId: string; name?: string; content: string; isError?: boolean };

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ChatOptions {
  tools?: ToolDef[];
  /** Ask for a single JSON object back. */
  json?: boolean;
  maxTokens?: number;
  /** Only sent to providers that still accept it. */
  temperature?: number;
  /** Reasoning effort, for providers that support it. */
  effort?: Effort;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type StopReason = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'other';

export interface ChatResult {
  text: string;
  toolCalls: ToolCall[];
  stop: StopReason;
  /** Ready to push onto the conversation for the next turn. */
  message: Extract<Msg, { role: 'assistant' }>;
  usage?: { input: number; output: number };
  provider: string;
  model: string;
}

export interface LlmProvider {
  readonly name: string;
  chat(model: string, messages: Msg[], opts: ChatOptions): Promise<ChatResult>;
  /** Text tokens as they arrive (voice uses this so speech can start early). */
  stream(model: string, messages: Msg[], opts: ChatOptions): AsyncIterable<string>;
}

export class LlmError extends Error {
  constructor(message: string, readonly provider: string, readonly retryable: boolean, readonly cause?: unknown) {
    super(message);
  }
}
