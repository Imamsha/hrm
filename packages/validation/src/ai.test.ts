import { describe, expect, it } from 'vitest';
import {
  aiMessageSchema,
  aiSettingsSchema,
  aiUsageQuerySchema,
  insightsQuerySchema,
  jobDraftSchema,
  ticketTriageSchema,
  writingCheckSchema,
} from './ai.js';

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

describe('Phase 12b request schemas', () => {
  it('checks the experience range of a job draft', () => {
    expect(jobDraftSchema.safeParse({ title: 'Payroll lead' }).success).toBe(true);
    const bad = jobDraftSchema.safeParse({
      title: 'Payroll lead',
      experienceMinYears: 5,
      experienceMaxYears: 2,
    });
    expect(bad.success).toBe(false);
  });

  it('limits insights to a year and an ordered range', () => {
    expect(insightsQuerySchema.safeParse({ from: '2026-01-01', to: '2026-12-31' }).success).toBe(
      true,
    );
    expect(insightsQuerySchema.safeParse({ from: '2026-02-01', to: '2026-01-01' }).success).toBe(
      false,
    );
    expect(insightsQuerySchema.safeParse({ from: '2025-01-01', to: '2026-06-30' }).success).toBe(
      false,
    );
  });

  it('asks for enough text before a writing check', () => {
    expect(writingCheckSchema.safeParse({ text: 'Good job.' }).success).toBe(false);
    expect(
      ticketTriageSchema.safeParse({ subject: 'VPN', description: 'Cannot connect' }).success,
    ).toBe(true);
  });
});
