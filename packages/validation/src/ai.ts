import { z } from 'zod';

/** AI platform and HR assistant (Phase 12a, ADR-020). */

const nullableInt = (max: number) =>
  z
    .union([z.coerce.number().int().min(1).max(max), z.literal(''), z.null()])
    .transform((v) => (v === '' ? null : v));

export const aiSettingsSchema = z.object({
  enabled: z.boolean(),
  dailyMessageLimit: nullableInt(10_000),
  monthlyTokenLimit: nullableInt(1_000_000_000_000),
  redactPii: z.boolean(),
});

export const aiMessageSchema = z.object({
  message: z.string().trim().min(1, 'Type a question').max(4000, 'Keep it under 4,000 characters'),
});

export const aiUsageQuerySchema = z.object({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM')
    .optional(),
});
