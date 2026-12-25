import { queryClient } from '@/lib/api';
import { secureJson, userKey } from '@/lib/secure-storage';
import { fail, ok, routeFetch } from '@/test/http';
import {
  enqueuePunch,
  flushPunchQueue,
  loadPunchQueue,
  MAX_QUEUED_PUNCHES,
  nextDirection,
  type QueuedPunch,
  TODAY_KEY,
  usePunchQueue,
} from './punch-queue';

const USER = '11111111-1111-4111-8111-111111111111';
const punch = (n: number, direction: 'IN' | 'OUT' = 'IN'): QueuedPunch => ({
  clientPunchId: `00000000-0000-4000-8000-00000000000${String(n)}`,
  direction,
  capturedAt: `2026-12-25T0${String(n)}:00:00.000Z`,
});

beforeEach(async () => {
  await secureJson.remove(userKey('punchQueue', USER));
  await loadPunchQueue(USER);
  queryClient.clear();
});
afterEach(() => {
  jest.restoreAllMocks();
});

test('the next direction counts punches still waiting', () => {
  expect(nextDirection({ nextDirection: 'IN' }, [])).toBe('IN');
  expect(nextDirection({ nextDirection: 'IN' }, [punch(1, 'IN')])).toBe('OUT');
  expect(nextDirection(undefined, [punch(1, 'IN'), punch(2, 'OUT')])).toBe('IN');
});

test('the queue survives an app restart and is capped', async () => {
  await enqueuePunch(USER, punch(1));
  usePunchQueue.setState({ items: [] });
  await loadPunchQueue(USER);
  expect(usePunchQueue.getState().items).toEqual([punch(1)]);

  for (let i = 1; i < MAX_QUEUED_PUNCHES; i++) await enqueuePunch(USER, punch(1));
  await expect(enqueuePunch(USER, punch(2))).rejects.toThrow(/Too many punches/);
});

test('sends oldest first, keeps punches on network or server errors, drops refused ones', async () => {
  await enqueuePunch(USER, punch(1, 'IN'));
  await enqueuePunch(USER, punch(2, 'OUT'));
  await enqueuePunch(USER, punch(3, 'IN'));

  // Server down: nothing leaves the queue.
  routeFetch({ 'POST /me/attendance/punches': fail(503, 'Unavailable') });
  await flushPunchQueue(USER);
  expect(usePunchQueue.getState().items).toHaveLength(3);
  jest.restoreAllMocks();

  // Back: the first is accepted, the second refused (too old), the third accepted.
  const http = routeFetch({
    'POST /me/attendance/punches': ({ body }) =>
      (body as QueuedPunch).clientPunchId === punch(2).clientPunchId
        ? fail(400, 'This punch is older than 12 hours; ask for a regularization.')
        : ok({ nextDirection: 'OUT', punches: [] }),
  });
  await flushPunchQueue(USER);

  expect(http.calls.map((c) => (c.body as QueuedPunch).clientPunchId)).toEqual([
    punch(1).clientPunchId,
    punch(2).clientPunchId,
    punch(3).clientPunchId,
  ]);
  expect(http.calls[0]?.body).toEqual({ source: 'MOBILE', ...punch(1, 'IN') });
  const state = usePunchQueue.getState();
  expect(state.items).toEqual([]);
  expect(state.rejected).toEqual([
    { punch: punch(2, 'OUT'), message: expect.stringMatching(/regularization/) as unknown },
  ]);
  expect(queryClient.getQueryData(TODAY_KEY)).toEqual({ nextDirection: 'OUT', punches: [] });
  // Cleared from the keystore as well.
  await loadPunchQueue(USER);
  expect(usePunchQueue.getState().items).toEqual([]);
});

test('a network failure stops sending and keeps the rest in order', async () => {
  await enqueuePunch(USER, punch(1));
  await enqueuePunch(USER, punch(2, 'OUT'));
  jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Network request failed'));
  await flushPunchQueue(USER);
  expect(usePunchQueue.getState().items).toEqual([punch(1), punch(2, 'OUT')]);
  expect(usePunchQueue.getState().rejected).toEqual([]);
});
