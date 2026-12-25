import { isCacheable } from './query-cache';

test('only attendance, leave and the claim list are written to the phone', () => {
  expect(isCacheable(['time', 'today'])).toBe(true);
  expect(isCacheable(['leave', 'balances'])).toBe(true);
  expect(isCacheable(['expenses', 'claims', 'mine'])).toBe(true);
  // Sensitive data never is.
  expect(isCacheable(['pay', 'payslips'])).toBe(false);
  expect(isCacheable(['me', 'employee'])).toBe(false);
  expect(isCacheable(['documents', 'letters'])).toBe(false);
  expect(isCacheable(['expenses', 'claim', 'c1'])).toBe(false);
});
