import { describe, expect, it, vi } from 'vitest';
import type { AiToolCall } from './ai-provider.js';
import { AnthropicProvider } from './providers/anthropic.provider.js';
import { OpenAiCompatibleProvider } from './providers/openai-compatible.provider.js';

// ----------------------------------------------------------------------------- Anthropic (SSE)

type Block =
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown };

/** Serialises a final message as the Messages API stream (the network boundary). */
function sse(
  blocks: Block[],
  stop: string,
  usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 },
) {
  const events: unknown[] = [
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-opus-5-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: usage.input,
          output_tokens: 0,
          cache_creation_input_tokens: usage.cacheWrite,
          cache_read_input_tokens: usage.cacheRead,
        },
      },
    },
  ];
  blocks.forEach((b, index) => {
    if (b.type === 'thinking') {
      events.push({
        type: 'content_block_start',
        index,
        content_block: { type: 'thinking', thinking: '', signature: '' },
      });
      events.push({
        type: 'content_block_delta',
        index,
        delta: { type: 'signature_delta', signature: b.signature },
      });
    } else if (b.type === 'text') {
      events.push({
        type: 'content_block_start',
        index,
        content_block: { type: 'text', text: '' },
      });
      events.push({
        type: 'content_block_delta',
        index,
        delta: { type: 'text_delta', text: b.text },
      });
    } else {
      events.push({
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} },
      });
      events.push({
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) },
      });
    }
    events.push({ type: 'content_block_stop', index });
  });
  events.push({
    type: 'message_delta',
    delta: { stop_reason: stop, stop_sequence: null },
    usage: { output_tokens: usage.output },
  });
  events.push({ type: 'message_stop' });
  const body = events
    .map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`)
    .join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function anthropic(fetchImpl: typeof fetch, fallbacks = true) {
  return new AnthropicProvider({
    apiKey: 'sk-ant-test',
    baseUrl: 'https://anthropic.test',
    model: '',
    effort: 'medium',
    fallbacks,
    maxOutputTokens: 16000,
    timeoutMs: 5000,
    fetch: fetchImpl,
  });
}

const bodies = (f: ReturnType<typeof vi.fn<typeof fetch>>) =>
  f.mock.calls.map((c) => JSON.parse(c[1]?.body as string) as Record<string, unknown>);

const tools = [
  {
    name: 'my_leave_balances',
    description: 'Leave balances',
    inputSchema: { type: 'object', properties: {} },
  },
];

describe('AnthropicProvider.runTurn', () => {
  it('runs the tool loop and replays assistant content verbatim', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        sse(
          [
            { type: 'thinking', thinking: '', signature: 'sig-1' },
            { type: 'tool_use', id: 'tu_1', name: 'my_leave_balances', input: {} },
            {
              type: 'tool_use',
              id: 'tu_2',
              name: 'search_company_knowledge',
              input: { query: 'leave policy' },
            },
          ],
          'tool_use',
          { input: 100, output: 20, cacheRead: 0, cacheWrite: 900 },
        ),
      )
      .mockResolvedValueOnce(
        sse([{ type: 'text', text: 'You have 12 days of casual leave.' }], 'end_turn', {
          input: 30,
          output: 12,
          cacheRead: 900,
          cacheWrite: 0,
        }),
      );
    const executed: AiToolCall[] = [];
    const res = await anthropic(f).runTurn({
      system: 'You are an HR assistant.',
      tools,
      transcript: [],
      userText: 'How much leave do I have?',
      executeTool: (c) => {
        executed.push(c);
        return Promise.resolve({ content: '{"casual":12}' });
      },
    });

    expect(res.stop).toBe('END');
    expect(res.text).toBe('You have 12 days of casual leave.');
    expect(executed.map((c) => c.name)).toEqual(['my_leave_balances', 'search_company_knowledge']);
    expect(executed[1]?.input).toEqual({ query: 'leave policy' });
    expect(res.usage).toEqual({
      inputTokens: 130,
      outputTokens: 32,
      cacheWriteTokens: 900,
      cacheReadTokens: 900,
    });
    expect(res.calls).toBe(2);

    const [first, second] = bodies(f);
    expect(first).toMatchObject({
      model: 'claude-opus-5-5',
      system: 'You are an HR assistant.',
      thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
      output_config: { effort: 'medium' },
      cache_control: { type: 'ephemeral' },
      fallbacks: 'default',
      stream: true,
    });
    const betaHeader = new Headers(f.mock.calls[0]?.[1]?.headers).get('anthropic-beta') ?? '';
    expect(betaHeader).toContain('thinking-binding-controls-2026-08-01');
    expect(betaHeader).toContain('server-side-fallback-2026-07-01');

    // The assistant turn goes back with its thinking block (signature intact) and both tool calls;
    // both results return in ONE user message.
    const msgs = second?.messages as { role: string; content: unknown }[];
    expect(msgs[1]?.role).toBe('assistant');
    expect(msgs[1]?.content).toEqual([
      expect.objectContaining({ type: 'thinking', signature: 'sig-1' }),
      expect.objectContaining({ type: 'tool_use', id: 'tu_1' }),
      expect.objectContaining({ type: 'tool_use', id: 'tu_2' }),
    ]);
    expect(msgs[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'tu_1', content: '{"casual":12}' },
        { type: 'tool_result', tool_use_id: 'tu_2', content: '{"casual":12}' },
      ],
    });
    // Appended = user message, tool round, final answer: replayed as-is next turn.
    expect(res.appended).toHaveLength(4);
  });

  it('replays the stored transcript before the new user message', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValue(sse([{ type: 'text', text: 'Yes.' }], 'end_turn'));
    const transcript = [
      { role: 'user', content: 'Hi' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '', signature: 'old' },
          { type: 'text', text: 'Hello' },
        ],
      },
    ];
    await anthropic(f, false).runTurn({
      system: 's',
      tools,
      transcript,
      userText: 'Next',
      executeTool: vi.fn(),
    });
    const [body] = bodies(f);
    expect(body?.messages).toEqual([...transcript, { role: 'user', content: 'Next' }]);
    expect(body).not.toHaveProperty('fallbacks');
  });

  it('never runs tools of a refused turn and appends nothing', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        sse([{ type: 'tool_use', id: 'tu_x', name: 'my_leave_balances', input: {} }], 'refusal'),
      );
    const exec = vi.fn();
    const res = await anthropic(f).runTurn({
      system: 's',
      tools,
      transcript: [],
      userText: 'x',
      executeTool: exec,
    });
    expect(res.stop).toBe('REFUSED');
    expect(res.appended).toEqual([]);
    expect(exec).not.toHaveBeenCalled();
  });

  it('stops after the tool round limit', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(
          sse([{ type: 'tool_use', id: 'tu', name: 'my_leave_balances', input: {} }], 'tool_use'),
        ),
      );
    const res = await anthropic(f).runTurn({
      system: 's',
      tools,
      transcript: [],
      userText: 'x',
      maxToolRounds: 2,
      executeTool: () => Promise.resolve({ content: 'ok' }),
    });
    expect(res.stop).toBe('TOOL_LIMIT');
    expect(f).toHaveBeenCalledTimes(3);
    expect(res.appended).toEqual([]);
  });

  it('reports HTTP errors without the response body', async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          type: 'error',
          error: { type: 'invalid_request_error', message: 'echo: secret' },
        }),
        {
          status: 400,
          headers: { 'content-type': 'application/json' },
        },
      ),
    );
    const err = await anthropic(f)
      .runTurn({ system: 's', tools, transcript: [], userText: 'x', executeTool: vi.fn() })
      .then(
        () => null,
        (e: unknown) => e as Error,
      );
    expect(err?.message).toBe('AI provider responded with HTTP 400');
  });
});

// ----------------------------------------------------------------------------- OpenAI-compatible

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('OpenAiCompatibleProvider.runTurn', () => {
  it('maps tools, tool calls and tool messages', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          model: 'm',
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'c1',
                    type: 'function',
                    function: { name: 'my_leave_balances', arguments: '{}' },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
          usage: { prompt_tokens: 50, completion_tokens: 5 },
        }),
      )
      .mockResolvedValueOnce(
        json({
          model: 'm',
          choices: [{ message: { content: ' 12 days ' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 60, completion_tokens: 4 },
        }),
      );
    const p = new OpenAiCompatibleProvider({
      baseUrl: 'https://llm.test/v1',
      apiKey: 'k',
      chatModel: 'm',
      embeddingModel: '',
      embeddingDimensions: 3,
      timeoutMs: 1000,
      fetch: f,
    });
    const res = await p.runTurn({
      system: 'sys',
      tools,
      transcript: [],
      userText: 'leave?',
      executeTool: () => Promise.resolve({ content: '{"casual":12}' }),
    });
    expect(res).toMatchObject({
      stop: 'END',
      text: '12 days',
      usage: { inputTokens: 110, outputTokens: 9 },
    });
    const [first, second] = bodies(f);
    expect(first?.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'my_leave_balances',
          description: 'Leave balances',
          parameters: { type: 'object', properties: {} },
        },
      },
    ]);
    expect((second?.messages as unknown[]).slice(0, 1)).toEqual([
      { role: 'system', content: 'sys' },
    ]);
    expect((second?.messages as unknown[]).at(-1)).toEqual({
      role: 'tool',
      tool_call_id: 'c1',
      content: '{"casual":12}',
    });
    // The system prompt is not part of the stored transcript.
    expect(res.appended[0]).toEqual({ role: 'user', content: 'leave?' });
    expect(res.appended).toHaveLength(4);
  });
});

// ----------------------------------------------------------------------------- extract (12b)

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const extractRequest = {
  system: 'Read the receipt.',
  content: [
    { type: 'text' as const, text: 'Categories: MEALS' },
    { type: 'image' as const, mediaType: 'image/png' as const, data: PNG },
  ],
  schema: { type: 'object', properties: { amount: { type: 'string' } }, required: ['amount'] },
  schemaName: 'receipt',
  effort: 'low' as const,
  maxOutputTokens: 4000,
};

describe('AnthropicProvider.extract', () => {
  it('sends structured output, effort, image blocks and fallbacks', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValue(sse([{ type: 'text', text: '{"amount":"766.50"}' }], 'end_turn'));
    const r = await anthropic(f).extract(extractRequest);
    expect(r).toMatchObject({ stop: 'END', output: { amount: '766.50' } });
    const [body] = bodies(f);
    expect(body).toMatchObject({
      system: 'Read the receipt.',
      max_tokens: 4000,
      thinking: { type: 'adaptive' },
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: extractRequest.schema },
      },
      fallbacks: 'default',
    });
    expect(body?.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Categories: MEALS' },
          {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') },
          },
        ],
      },
    ]);
    expect(new Headers(f.mock.calls[0]?.[1]?.headers).get('anthropic-beta')).toContain(
      'server-side-fallback-2026-07-01',
    );
  });

  it('never parses refused or cut-off answers', async () => {
    const refused = vi
      .fn<typeof fetch>()
      .mockResolvedValue(sse([{ type: 'text', text: '{"amount":"1"}' }], 'refusal'));
    expect(await anthropic(refused).extract(extractRequest)).toMatchObject({
      stop: 'REFUSED',
      output: null,
    });
    const cut = vi
      .fn<typeof fetch>()
      .mockResolvedValue(sse([{ type: 'text', text: '{"amou' }], 'max_tokens'));
    expect(await anthropic(cut).extract(extractRequest)).toMatchObject({
      stop: 'MAX_TOKENS',
      output: null,
    });
  });

  it('sends scanned PDFs as document blocks', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValue(sse([{ type: 'text', text: '{"amount":"1"}' }], 'end_turn'));
    const p = anthropic(f);
    expect(p.readsPdf).toBe(true);
    await p.extract({
      ...extractRequest,
      content: [{ type: 'pdf', data: Buffer.from('%PDF-1.4') }],
    });
    const content = (bodies(f)[0]?.messages as { content: { type: string }[] }[])[0]?.content;
    expect(content?.[0]).toMatchObject({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf' },
    });
  });
});

describe('OpenAiCompatibleProvider.extract', () => {
  const provider = (f: typeof fetch) =>
    new OpenAiCompatibleProvider({
      baseUrl: 'https://llm.test/v1',
      apiKey: 'k',
      chatModel: 'm',
      embeddingModel: '',
      embeddingDimensions: 3,
      timeoutMs: 5000,
      fetch: f,
    });

  it('uses a strict json_schema response format and image data URLs', async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(
      json({
        model: 'm',
        choices: [{ message: { content: '{"amount":"10"}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 20, completion_tokens: 6 },
      }),
    );
    const r = await provider(f).extract(extractRequest);
    expect(r).toMatchObject({ stop: 'END', output: { amount: '10' }, model: 'm' });
    expect(r.usage).toMatchObject({ inputTokens: 20, outputTokens: 6 });
    const [body] = bodies(f);
    expect(body?.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'receipt', strict: true, schema: extractRequest.schema },
    });
    const user = (body?.messages as { role: string; content: unknown }[]).find(
      (m) => m.role === 'user',
    );
    expect(user?.content).toEqual([
      { type: 'text', text: 'Categories: MEALS' },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG.toString('base64')}` } },
    ]);
  });

  it('maps refusals, content filters and length stops', async () => {
    const answer = (message: object, finish: string) =>
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          json({ model: 'm', choices: [{ message, finish_reason: finish }], usage: {} }),
        );
    expect(
      (await provider(answer({ content: null, refusal: 'no' }, 'stop')).extract(extractRequest))
        .stop,
    ).toBe('REFUSED');
    expect(
      (await provider(answer({ content: '' }, 'content_filter')).extract(extractRequest)).stop,
    ).toBe('REFUSED');
    expect(
      (await provider(answer({ content: '{"am' }, 'length')).extract(extractRequest)).stop,
    ).toBe('MAX_TOKENS');
  });

  it('cannot read PDFs', async () => {
    const p = provider(vi.fn<typeof fetch>());
    expect(p.readsPdf).toBe(false);
    await expect(
      p.extract({ ...extractRequest, content: [{ type: 'pdf', data: Buffer.from('%PDF') }] }),
    ).rejects.toThrow();
  });
});
