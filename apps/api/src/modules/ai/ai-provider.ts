/**
 * Provider-agnostic AI contracts. Business modules depend on these interfaces only, never on
 * a vendor SDK, so providers can be swapped or routed per tenant without touching domain code.
 *
 * Security model (ADR-006, implemented in Phase 12a by ADR-020):
 *  - Providers are called only by server-side services after authorization checks.
 *  - Retrieval is tenant- and permission-filtered BEFORE content reaches a prompt.
 *  - LLMs never receive database credentials or free-form SQL capabilities.
 *  - Usage (tokens, latency, model) is returned on every call for cost tracking and audit.
 */
export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatResult {
  content: string;
  model: string;
  finishReason: string | null;
  usage: TokenUsage;
  latencyMs: number;
}

export interface EmbeddingRequest {
  inputs: string[];
  model?: string;
  signal?: AbortSignal;
}

export interface EmbeddingResult {
  vectors: number[][];
  model: string;
  dimensions: number;
  usage: Pick<TokenUsage, 'promptTokens' | 'totalTokens'>;
  latencyMs: number;
}

/** A tool the model may call. `inputSchema` is JSON Schema (generated from Zod). */
export interface AiToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AiToolCall {
  id: string;
  name: string;
  /** Parsed JSON input, or `undefined` when the provider sent unparseable JSON. */
  input: unknown;
}

export interface AiToolResult {
  content: string;
  isError?: boolean;
}

export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
}

export interface AiTurnRequest {
  /** Frozen for the whole conversation (replayed thinking is bound to it). */
  system: string;
  /** Frozen for the whole conversation. */
  tools: AiToolSpec[];
  /** Provider-native messages of earlier turns, exactly as returned in `appended`. */
  transcript: unknown[];
  userText: string;
  /** Runs one tool call (authorization, validation and audit happen in the caller). */
  executeTool: (call: AiToolCall) => Promise<AiToolResult>;
  maxToolRounds?: number;
  signal?: AbortSignal;
}

export type TurnStop = 'END' | 'REFUSED' | 'MAX_TOKENS' | 'TOOL_LIMIT';

export interface AiTurnResult {
  stop: TurnStop;
  /** Final answer text ('' unless `stop` is END). */
  text: string;
  /**
   * Native messages to append to the transcript (user message, tool rounds, final answer).
   * Empty unless `stop` is END: an unfinished turn is never replayed.
   */
  appended: unknown[];
  /** Model that produced the final response (a fallback model when one answered). */
  model: string;
  usage: TurnUsage;
  calls: number;
  latencyMs: number;
}

/** One piece of user content for an extraction call. */
export type AiContentPart =
  | { type: 'text'; text: string }
  | {
      type: 'image';
      mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
      data: Buffer;
    }
  /** A PDF without a usable text layer (scanned). Providers that cannot read PDFs reject it. */
  | { type: 'pdf'; data: Buffer };

export interface AiExtractRequest {
  system: string;
  content: AiContentPart[];
  /** Model-facing JSON Schema (already simplified for structured outputs). */
  schema: Record<string, unknown>;
  /** A short name for the schema (OpenAI-compatible `json_schema.name`). */
  schemaName: string;
  effort: 'low' | 'medium' | 'high';
  maxOutputTokens: number;
  signal?: AbortSignal;
}

export type ExtractStop = 'END' | 'REFUSED' | 'MAX_TOKENS';

export interface AiExtractResult {
  stop: ExtractStop;
  /** Parsed JSON (unvalidated) when `stop` is END and the text parsed, otherwise null. */
  output: unknown;
  model: string;
  usage: TurnUsage;
  latencyMs: number;
}

export interface AiProvider {
  readonly id: string;
  readonly enabled: boolean;
  chat(request: ChatRequest): Promise<ChatResult>;
  embed(request: EmbeddingRequest): Promise<EmbeddingResult>;
  /** Default chat model, or null when disabled. */
  readonly model: string | null;
  /** One assistant turn with a bounded tool loop (Phase 12a, ADR-020). */
  runTurn(request: AiTurnRequest): Promise<AiTurnResult>;
  /** One structured-output call, optionally with an image or PDF (Phase 12b, ADR-021). */
  extract(request: AiExtractRequest): Promise<AiExtractResult>;
  /** Whether `extract` accepts `pdf` parts (scanned documents). */
  readonly readsPdf: boolean;
}

/** Embeddings, configured separately from chat (Anthropic has no embeddings API). */
export interface EmbeddingProvider {
  readonly enabled: boolean;
  readonly model: string | null;
  readonly dimensions: number;
  embed(request: EmbeddingRequest): Promise<EmbeddingResult>;
}

/** Injection token for the configured provider. */
export const AI_PROVIDER = Symbol('AI_PROVIDER');

/** Injection token for the configured embeddings endpoint. */
export const AI_EMBEDDINGS = Symbol('AI_EMBEDDINGS');
