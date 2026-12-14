import Anthropic from '@anthropic-ai/sdk';
import type {
  AiExtractRequest,
  AiExtractResult,
  AiProvider,
  AiToolCall,
  AiTurnRequest,
  AiTurnResult,
  ChatRequest,
  ChatResult,
  EmbeddingResult,
  TurnUsage,
} from '../ai-provider.js';
import { AiProviderError } from './openai-compatible.provider.js';

type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
type StreamParams = Parameters<Anthropic['beta']['messages']['stream']>[0];

export interface AnthropicConfig {
  /** Empty: the SDK resolves ANTHROPIC_API_KEY or an `ant auth login` profile. */
  apiKey: string;
  baseUrl: string;
  model: string;
  effort: Effort;
  /** Server-side refusal fallbacks (`fallbacks: "default"`). */
  fallbacks: boolean;
  maxOutputTokens: number;
  timeoutMs: number;
  fetch?: typeof fetch;
}

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';

/**
 * Beta features used on every request (ADR-020):
 * - server-side refusal fallbacks;
 * - thinking block binding controls, so a replay that ever fails the conversation check degrades
 *   (drops the stale thinking) instead of failing the user's turn.
 */
const BETA_FALLBACK = 'server-side-fallback-2026-07-01';
const BETA_BINDING = 'thinking-binding-controls-2026-08-01';

/**
 * Adapter for Anthropic's Claude through the official SDK. The conversation transcript is kept in
 * Claude's native format and replayed verbatim (thinking blocks included), so each conversation's
 * history stays append-only.
 */
export class AnthropicProvider implements AiProvider {
  readonly id = 'anthropic';
  readonly enabled = true;
  readonly readsPdf = true;
  readonly model: string;
  private readonly client: Anthropic;

  constructor(private readonly config: AnthropicConfig) {
    this.model = config.model || DEFAULT_ANTHROPIC_MODEL;
    this.client = new Anthropic({
      ...(config.apiKey ? { apiKey: config.apiKey } : {}),
      ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
      timeout: config.timeoutMs,
      maxRetries: 2,
      ...(config.fetch ? { fetch: config.fetch } : {}),
    });
  }

  private params(
    system: string,
    tools: AiTurnRequest['tools'],
    messages: Anthropic.Beta.BetaMessageParam[],
  ) {
    const betas: Anthropic.Beta.AnthropicBeta[] = [BETA_BINDING];
    if (this.config.fallbacks) betas.push(BETA_FALLBACK);
    return {
      model: this.model,
      max_tokens: this.config.maxOutputTokens,
      system,
      messages,
      ...(tools.length
        ? {
            tools: tools.map((t): Anthropic.Beta.BetaTool => ({
              name: t.name,
              description: t.description,
              input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
            })),
          }
        : {}),
      thinking: {
        type: 'adaptive' as const,
        block_binding: { prefix_mismatch_behavior: 'drop_block' as const },
      },
      output_config: { effort: this.config.effort },
      cache_control: { type: 'ephemeral' as const },
      ...(this.config.fallbacks ? { fallbacks: 'default' as const } : {}),
      betas,
    };
  }

  private async call(
    params: StreamParams,
    signal?: AbortSignal,
  ): Promise<Anthropic.Beta.BetaMessage> {
    try {
      return await this.client.beta.messages
        .stream(params, signal ? { signal } : undefined)
        .finalMessage();
    } catch (err) {
      if (err instanceof Anthropic.APIError) {
        // Error bodies can echo request content; keep only the status.
        const status = typeof err.status === 'number' ? err.status : undefined;
        throw new AiProviderError(
          status ? `AI provider responded with HTTP ${String(status)}` : 'AI provider unreachable',
          status,
          status === undefined || status === 429 || status >= 500,
        );
      }
      throw new AiProviderError('AI provider request failed', undefined, true, { cause: err });
    }
  }

  async chat(request: ChatRequest): Promise<ChatResult> {
    if (request.messages.length === 0)
      throw new AiProviderError('At least one message is required');
    const started = performance.now();
    const system = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const messages = request.messages
      .filter((m) => m.role !== 'system')
      .map((m): Anthropic.Beta.BetaMessageParam => ({
        role: m.role as 'user' | 'assistant',
        content: m.content,
      }));
    const msg = await this.call(this.params(system, [], messages), request.signal);
    const u = usageOf(msg);
    return {
      content: msg.stop_reason === 'refusal' ? '' : textOf(msg),
      model: msg.model,
      finishReason: msg.stop_reason,
      usage: {
        promptTokens: u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens,
        completionTokens: u.outputTokens,
        totalTokens: u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens + u.outputTokens,
      },
      latencyMs: Math.round(performance.now() - started),
    };
  }

  /**
   * One structured-output call (ADR-021): the answer is constrained to `schema` with
   * `output_config.format`, images and scanned PDFs go in as base64 blocks. The caller re-validates.
   */
  async extract(request: AiExtractRequest): Promise<AiExtractResult> {
    const started = performance.now();
    const content = request.content.map((p): Anthropic.Beta.BetaContentBlockParam => {
      if (p.type === 'text') return { type: 'text', text: p.text };
      if (p.type === 'image')
        return {
          type: 'image',
          source: { type: 'base64', media_type: p.mediaType, data: p.data.toString('base64') },
        };
      return {
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: p.data.toString('base64') },
      };
    });
    const betas: Anthropic.Beta.AnthropicBeta[] = [];
    if (this.config.fallbacks) betas.push(BETA_FALLBACK);
    const msg = await this.call(
      {
        model: this.model,
        max_tokens: request.maxOutputTokens,
        system: request.system,
        messages: [{ role: 'user', content }],
        thinking: { type: 'adaptive' as const },
        output_config: {
          effort: request.effort,
          format: { type: 'json_schema' as const, schema: request.schema },
        },
        ...(this.config.fallbacks ? { fallbacks: 'default' as const } : {}),
        ...(betas.length ? { betas } : {}),
      },
      request.signal,
    );
    const usage = usageOf(msg);
    const base = { model: msg.model, usage, latencyMs: Math.round(performance.now() - started) };
    // A refusal or a cut-off answer may not match the schema: never parse it.
    if (msg.stop_reason === 'refusal') return { stop: 'REFUSED', output: null, ...base };
    if (msg.stop_reason === 'max_tokens') return { stop: 'MAX_TOKENS', output: null, ...base };
    let output: unknown;
    try {
      output = JSON.parse(textOf(msg));
    } catch {
      output = null;
    }
    return { stop: 'END', output, ...base };
  }

  embed(): Promise<EmbeddingResult> {
    return Promise.reject(
      new AiProviderError('Anthropic has no embeddings API; configure AI_EMBEDDING_PROVIDER'),
    );
  }

  async runTurn(request: AiTurnRequest): Promise<AiTurnResult> {
    const started = performance.now();
    const maxRounds = request.maxToolRounds ?? 6;
    const history = request.transcript as Anthropic.Beta.BetaMessageParam[];
    const messages: Anthropic.Beta.BetaMessageParam[] = [
      ...history,
      { role: 'user', content: request.userText },
    ];
    const usage: TurnUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    };
    let calls = 0;
    let model = this.model;
    const done = (stop: AiTurnResult['stop'], text = ''): AiTurnResult => ({
      stop,
      text,
      appended: stop === 'END' ? messages.slice(history.length) : [],
      model,
      usage,
      calls,
      latencyMs: Math.round(performance.now() - started),
    });

    for (let round = 0; ; round++) {
      const msg = await this.call(
        this.params(request.system, request.tools, messages),
        request.signal,
      );
      calls++;
      model = msg.model;
      const u = usageOf(msg);
      usage.inputTokens += u.inputTokens;
      usage.outputTokens += u.outputTokens;
      usage.cacheWriteTokens += u.cacheWriteTokens;
      usage.cacheReadTokens += u.cacheReadTokens;

      // A refusal can cut a tool call off mid-input: never run that turn's tools.
      if (msg.stop_reason === 'refusal') return done('REFUSED');
      if (msg.stop_reason === 'max_tokens') return done('MAX_TOKENS');

      const toolUses = msg.content.filter(
        (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use',
      );
      // The full content (thinking, text and tool_use blocks) goes back unchanged.
      messages.push({ role: 'assistant', content: msg.content });
      if (toolUses.length === 0) return done('END', textOf(msg));
      if (round >= maxRounds) return done('TOOL_LIMIT');

      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const use of toolUses) {
        const call: AiToolCall = { id: use.id, name: use.name, input: use.input };
        const r = await request.executeTool(call);
        results.push({
          type: 'tool_result',
          tool_use_id: use.id,
          content: r.content,
          ...(r.isError ? { is_error: true } : {}),
        });
      }
      // All results of one round go back in a single user message.
      messages.push({ role: 'user', content: results });
    }
  }
}

function textOf(msg: Anthropic.Beta.BetaMessage): string {
  return msg.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
}

function usageOf(msg: Anthropic.Beta.BetaMessage): TurnUsage {
  const u = msg.usage;
  return {
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
  };
}
