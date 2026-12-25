import { z } from 'zod';
import { NOTIFICATION_CATEGORIES } from '@hrm/shared-types';

/** Inbox page: newest first, older pages by cursor. */
export const notificationListQuerySchema = z.object({
  before: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  unread: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export const notificationPreferencesSchema = z.object({
  preferences: z
    .array(z.object({ category: z.enum(NOTIFICATION_CATEGORIES), pushEnabled: z.boolean() }))
    .min(1)
    .max(NOTIFICATION_CATEGORIES.length)
    .refine((list) => new Set(list.map((p) => p.category)).size === list.length, {
      message: 'Each category once',
    }),
});

/** Expo push tokens only (`ExponentPushToken[…]`). */
export const pushTokenSchema = z
  .string()
  .trim()
  .regex(/^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,180}\]$/, 'Not an Expo push token');

export const registerPushDeviceSchema = z.object({
  token: pushTokenSchema,
  platform: z.enum(['ios', 'android']),
  deviceName: z
    .string()
    .trim()
    .max(100)
    .optional()
    .transform((v) => (v ? v : null)),
});

export const unregisterPushDeviceSchema = z.object({ token: pushTokenSchema });
