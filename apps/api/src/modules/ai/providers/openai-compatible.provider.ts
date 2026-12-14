import { z } from 'zod';
import type {
  AiExtractRequest,
  AiExtractResult,
  AiProvider,
  AiTurnRequest,
  AiTurnResult,
  ChatRequest,
  ChatResult,
  EmbeddingRequest,
  EmbeddingResult,
} from '../ai-provider.js';

export interface OpenAiCompatibleConfig {
  baseUrl: string;
  apiKey: string;
  chatModel: string;
  embeddingModel: string;
  /** Must match the pgvector column dimension; mismatches are rejected. */
  embeddingDimensions: number;
  timeoutMs: number;
  fetch?: typeof fetch;
}

const usageSchema = z
  .object({
    prompt_tokens: z.number().int().nonnegative().default(0),
    completion_tokens: z.number().int().nonnegative().default(0),
    total_tokens: z.number().int().nonnegative().default(0),
  })
  .partial()
  .default({});

const chatResponseSchema = z.object({
  model: z.string(),
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable() }),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .min(1),
  usage: usageSchema,
});

const turnResponseSchema = z.object({
  model: z.string(),
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
          refusal: z.string().nullable().optional(),
          tool_calls: z
            .array(
              z.object({
                id: z.string(),
                type: z.literal('function').optional(),
                function: z.object({ name: z.string(), arguments: z.string() }),
              }),
            )
            .nullable()
            .optional(),
        }),
        finish_reason: z.string().nullable().optional(),
      }),
    )
    .min(1),
  usage: usageSchema,
});

type OaiMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: {
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
      }[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

const embeddingResponseSchema = z.object({
  model: z.string(),
  data: z.array(z.object({ index: z.number().int(), embedding: z.array(z.number()) })),
  usage: usageSchema,
});

export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly retryable = false,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'AiProviderError';
  }
}

/**
 * Adapter for any OpenAI-compatible HTTP API (OpenAI, Azure OpenAI-compatible gateways,
 * vLLM, Ollama, LiteLLM, ...). Uses `fetch` directly: no vendor SDK dependency.
 */
export class OpenAiCompatibleProvider implements AiProvider {
  readonly id = 'openai-compatible';
  readonly enabled = true;
  /** PDFs are not part of the OpenAI-compatible chat format; scanned PDFs need Claude. */
  readonly readsPdf = false;
  readonly model: string | null;
  readonly dimensions: number;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;

  constructor(private readonly config: OpenAiCompatibleConfig) {
    this.fetchImpl = config.fetch ?? globalThis.fetch.bind(globalThis);
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.model = config.chatModel || null;
    this.dimensions = config.embeddingDimensions;
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    const timeout = AbortSignal.timeout(this.config.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: combined,
      });
    } catch (err) {
      const timedOut = timeout.aborted;
      throw new AiProviderError(
        timedOut ? 'AI provider request timed out' : 'AI provider unreachable',
        undefined,
        true,
        {
          cause: err,
        },
      );
    }
    if (!res.ok) {
      // Provider error bodies may echo prompts; never include them in the thrown message.
      throw new AiProviderError(
        `AI provider responded with HTTP ${res.status}`,
        res.status,
        res.status === 429 || res.status >= 500,
      );
    }
    return res.json();
  }

  async chat(request: ChatRequest): Promise<ChatResult> {
    if (request.messages.length === 0)
      throw new AiProviderError('At least one message is required');
    const started = performance.now();
    const raw = await this.post(
      '/chat/completions',
      {
        model: request.model ?? this.config.chatModel,
        messages: request.messages,
        ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
        ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
      },
      request.signal,
    );
    const parsed = chatResponseSchema.safeParse(raw);
    if (!parsed.success)
      throw new AiProviderError('AI provider returned an unexpected chat response');
    const choice = parsed.data.choices[0];
    const u = parsed.data.usage;
    return {
      content: choice?.message.content ?? '',
      model: parsed.data.model,
      finishReason: choice?.finish_reason ?? null,
      usage: {
        promptTokens: u.prompt_tokens ?? 0,
        completionTokens: u.completion_tokens ?? 0,
        totalTokens: u.total_tokens ?? (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0),
      },
      latencyMs: Math.round(performance.now() - started),
    };
  }

  /**
   * One assistant turn with tool calling (OpenAI `tools` / `tool_calls` / `tool` messages).
   * The system prompt is sent on every request and never stored in the transcript.
   */
  async runTurn(request: AiTurnRequest): Promise<AiTurnResult> {
    const started = performance.now();
    const maxRounds = request.maxToolRounds ?? 6;
    const history = request.transcript as OaiMessage[];
    const messages: OaiMessage[] = [...history, { role: 'user', content: request.userText }];
    const usage = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 };
    let calls = 0;
    let model = this.config.chatModel;
    const done = (stop: AiTurnResult['stop'], text = ''): AiTurnResult => ({
      stop,
      text,
      appended: stop === 'END' ? messages.slice(history.length) : [],
      model,
      usage,
      calls,
      latencyMs: Math.round(performance.now() - started),
    });
    const tools = request.tools.map((t) => ({
      type: 'function' as const,
      function: { name: t.name, description: t.description, parameters: t.inputSchema },
    }));

    for (let round = 0; ; round++) {
      const raw = await this.post(
        '/chat/completions',
        {
          model: this.config.chatModel,
          messages: [{ role: 'system', content: request.system }, ...messages],
          ...(tools.length ? { tools } : {}),
        },
        request.signal,
      );
      calls++;
      const parsed = turnResponseSchema.safeParse(raw);
      if (!parsed.success)
        throw new AiProviderError('AI provider returned an unexpected chat response');
      model = parsed.data.model;
      usage.inputTokens += parsed.data.usage.prompt_tokens ?? 0;
      usage.outputTokens += parsed.data.usage.completion_tokens ?? 0;
      const choice = parsed.data.choices[0];
      const finish = choice?.finish_reason ?? null;
      if (finish === 'content_filter') return done('REFUSED');
      if (finish === 'length') return done('MAX_TOKENS');
      const toolCalls = choice?.message.tool_calls ?? [];
      const content = choice?.message.content ?? null;
      messages.push({
        role: 'assistant',
        content,
        ...(toolCalls.length
          ? {
              tool_calls: toolCalls.map((c) => ({
                id: c.id,
                type: 'function' as const,
                function: c.function,
              })),
            }
          : {}),
      });
      if (toolCalls.length === 0) return done('END', (content ?? '').trim());
      if (round >= maxRounds) return done('TOOL_LIMIT');
      for (const c of toolCalls) {
        let input: unknown;
        try {
          input = JSON.parse(c.function.arguments || '{}');
        } catch {
          input = undefined;
        }
        const r = await request.executeTool({ id: c.id, name: c.function.name, input });
        messages.push({ role: 'tool', tool_call_id: c.id, content: r.content });
      }
    }
  }

  /**
   * One structured-output call (ADR-021) with `response_format: json_schema` (strict). Images go
   * in as data-URL `image_url` parts. The caller re-validates the output.
   */
  async extract(request: AiExtractRequest): Promise<AiExtractResult> {
    const started = performance.now();
    const content = request.content.map((p) => {
      if (p.type === 'text') return { type: 'text', text: p.text };
      if (p.type === 'image')
        return {
          type: 'image_url',
          image_url: { url: `data:${p.mediaType};base64,${p.data.toString('base64')}` },
        };
      throw new AiProviderError('This AI provider cannot read scanned PDFs');
    });
    const raw = await this.post(
      '/chat/completions',
      {
        model: this.config.chatModel,
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content },
        ],
        max_tokens: request.maxOutputTokens,
        response_format: {
          type: 'json_schema',
          json_schema: { name: request.schemaName, strict: true, schema: request.schema },
        },
      },
      request.signal,
    );
    const parsed = turnResponseSchema.safeParse(raw);
    if (!parsed.success)
      throw new AiProviderError('AI provider returned an unexpected chat response');
    const choice = parsed.data.choices[0];
    const u = parsed.data.usage;
    const base = {
      model: parsed.data.model,
      usage: {
        inputTokens: u.prompt_tokens ?? 0,
        outputTokens: u.completion_tokens ?? 0,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
      },
      latencyMs: Math.round(performance.now() - started),
    };
    const finish = choice?.finish_reason ?? null;
    if (finish === 'content_filter' || choice?.message.refusal)
      return { stop: 'REFUSED', output: null, ...base };
    if (finish === 'length') return { stop: 'MAX_TOKENS', output: null, ...base };
    let output: unknown;
    try {
      output = JSON.parse(choice?.message.content ?? '');
    } catch {
      output = null;
    }
    return { stop: 'END', output, ...base };
  }

  async embed(request: EmbeddingRequest): Promise<EmbeddingResult> {
    if (request.inputs.length === 0) throw new AiProviderError('At least one input is required');
    if (!this.config.embeddingModel) throw new AiProviderError('No embedding model is configured');
    const started = performance.now();
    const raw = await this.post(
      '/embeddings',
      {
        model: request.model ?? this.config.embeddingModel,
        input: request.inputs,
        dimensions: this.config.embeddingDimensions,
      },
      request.signal,
    );
    const parsed = embeddingResponseSchema.safeParse(raw);
    if (!parsed.success)
      throw new AiProviderError('AI provider returned an unexpected embedding response');
    const ordered = [...parsed.data.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    if (ordered.length !== request.inputs.length) {
      throw new AiProviderError(
        'AI provider returned a different number of embeddings than inputs',
      );
    }
    for (const v of ordered) {
      if (v.length !== this.config.embeddingDimensions) {
        throw new AiProviderError(
          `Embedding dimension ${v.length} does not match configured ${this.config.embeddingDimensions}`,
        );
      }
    }
    const u = parsed.data.usage;
    return {
      vectors: ordered,
      model: parsed.data.model,
      dimensions: this.config.embeddingDimensions,
      usage: {
        promptTokens: u.prompt_tokens ?? 0,
        totalTokens: u.total_tokens ?? u.prompt_tokens ?? 0,
      },
      latencyMs: Math.round(performance.now() - started),
    };
  }
}
