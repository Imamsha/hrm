import { kioskToken } from './kiosk-token';

test('reads the token from the kiosk URL or a bare token', () => {
  expect(kioskToken('https://hrm.example/attendance/qr?t=abc.def-123_xyz')).toBe('abc.def-123_xyz');
  expect(kioskToken('https://hrm.example/attendance/qr?x=1&t=abc%2Bdef12345#top')).toBe(
    'abc+def12345',
  );
  expect(kioskToken('  abcdefghijkl  ')).toBe('abcdefghijkl');
});

test('ignores codes that are not kiosk tokens', () => {
  expect(kioskToken('short')).toBeNull();
  expect(kioskToken('hello world, not a token')).toBeNull();
  expect(kioskToken('x'.repeat(2001))).toBeNull();
});
