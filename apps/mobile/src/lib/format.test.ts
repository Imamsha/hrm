import { inr, monthName, time } from './format';

test('formats rupee amounts with Indian grouping from decimal strings', () => {
  expect(inr('1234567.5')).toBe('₹12,34,567.50');
  expect(inr('999')).toBe('₹999.00');
  expect(inr('-100000.25')).toBe('−₹1,00,000.25');
  expect(inr(null)).toBe('—');
});

test('names months and shows a dash for missing times', () => {
  expect(monthName(2026, 12)).toBe('December 2026');
  expect(time(null)).toBe('—');
});
