import { z } from 'zod';
import { EMPLOYMENT_TYPES } from './employees.js';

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

// ---------------------------------------------------------------------------------- Phase 12b

/** AI features in the modules (ADR-021). Every result is a suggestion a person reviews. */

export const jobDraftSchema = z
  .object({
    title: z.string().trim().min(2, 'Enter the job title').max(200),
    departmentId: z.uuid().optional(),
    employmentType: z.enum(EMPLOYMENT_TYPES).optional(),
    experienceMinYears: z.coerce.number().int().min(0).max(50).optional(),
    experienceMaxYears: z.coerce.number().int().min(0).max(50).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .refine(
    (v) =>
      v.experienceMinYears === undefined ||
      v.experienceMaxYears === undefined ||
      v.experienceMaxYears >= v.experienceMinYears,
    { path: ['experienceMaxYears'], message: 'Must be at least the minimum' },
  );

export const ticketTriageSchema = z.object({
  subject: z.string().trim().min(3, 'Enter a subject').max(200),
  description: z.string().trim().min(1).max(5000),
});

export const writingCheckSchema = z.object({
  text: z
    .string()
    .trim()
    .min(20, 'Write at least a sentence first')
    .max(5000, 'Keep it under 5,000 characters'),
});

export const goalIdeasSchema = z.object({
  notes: z.string().trim().max(1000).optional(),
});

export const insightsQuerySchema = z
  .object({ from: z.iso.date(), to: z.iso.date() })
  .refine((v) => v.to >= v.from, { path: ['to'], message: 'Must be on or after the start' })
  .refine((v) => Date.parse(v.to) - Date.parse(v.from) <= 366 * 86_400_000, {
    path: ['to'],
    message: 'Choose a range of at most a year',
  });
