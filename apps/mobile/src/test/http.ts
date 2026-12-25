/**
 * Test-only HTTP stand-in: routes `fetch` calls by "METHOD /path" to canned API envelopes, so the
 * real API client, query hooks and screens run unchanged. Unrouted calls fail the test loudly.
 */
const meta = { requestId: 'r', timestamp: '2026-12-25T00:00:00.000Z' };

export const ok = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: true, data, meta }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export const fail = (
  status: number,
  message: string,
  details: { path: string; message: string }[] = [],
) =>
  new Response(
    JSON.stringify({
      success: false,
      error: { code: status === 400 ? 'VALIDATION_FAILED' : 'ERROR', message, details },
      meta,
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );

export interface Call {
  method: string;
  path: string;
  /** Query-string values (routing ignores them). */
  query: Record<string, string>;
  body: unknown;
}

type Handler = Response | ((call: Call) => Response | Promise<Response>);

export function routeFetch(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const method = init?.method ?? 'GET';
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const raw = init?.body;
    const call: Call = {
      method,
      path,
      query: Object.fromEntries(url.searchParams),
      body: typeof raw === 'string' ? JSON.parse(raw) : raw,
    };
    calls.push(call);
    const handler = routes[`${method} ${path}`];
    if (!handler) throw new Error(`Unexpected request ${method} ${path}`);
    const res = typeof handler === 'function' ? await handler(call) : handler.clone();
    return res;
  });
  return {
    calls,
    find: (method: string, path: string) =>
      calls.filter((c) => c.method === method && c.path === path),
  };
}
