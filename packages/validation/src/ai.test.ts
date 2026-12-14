import { describe, expect, it } from 'vitest';
import { aiMessageSchema, aiSettingsSchema, aiUsageQuerySchema } from './ai.js';

describe('AI validation', () => {
  it('normalises empty limits to null', () => {
    expect(
      aiSettingsSchema.parse({
        enabled: true,
        dailyMessageLimit: '',
        monthlyTokenLimit: null,
        redactPii: true,
      }),
    ).toEqual({ enabled: true, dailyMessageLimit: null, monthlyTokenLimit: null, redactPii: true });
    expect(
      aiSettingsSchema.parse({
        enabled: false,
        dailyMessageLimit: '25',
        monthlyTokenLimit: 500000,
        redactPii: false,
      }).dailyMessageLimit,
    ).toBe(25);
    expect(
      aiSettingsSchema.safeParse({
        enabled: true,
        dailyMessageLimit: 0,
        monthlyTokenLimit: null,
        redactPii: true,
      }).success,
    ).toBe(false);
  });

  it('trims and bounds messages', () => {
    expect(aiMessageSchema.parse({ message: '  hi  ' }).message).toBe('hi');
    expect(aiMessageSchema.safeParse({ message: '   ' }).success).toBe(false);
    expect(aiMessageSchema.safeParse({ message: 'x'.repeat(4001) }).success).toBe(false);
  });

  it('accepts YYYY-MM months only', () => {
    expect(aiUsageQuerySchema.safeParse({ month: '2026-12' }).success).toBe(true);
    expect(aiUsageQuerySchema.safeParse({ month: '2026-13' }).success).toBe(false);
  });
});
