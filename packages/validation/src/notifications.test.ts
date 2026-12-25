import { describe, expect, it } from 'vitest';
import {
  notificationListQuerySchema,
  notificationPreferencesSchema,
  registerPushDeviceSchema,
} from './notifications.js';

describe('notifications', () => {
  it('pages the inbox with sane limits', () => {
    expect(notificationListQuerySchema.parse({})).toEqual({ limit: 20, unread: false });
    expect(notificationListQuerySchema.parse({ unread: 'true', limit: '5' })).toMatchObject({
      unread: true,
      limit: 5,
    });
    expect(notificationListQuerySchema.safeParse({ limit: 500 }).success).toBe(false);
    expect(notificationListQuerySchema.safeParse({ before: 'x' }).success).toBe(false);
  });

  it('accepts only Expo push tokens', () => {
    const ok = { token: 'ExponentPushToken[abcdefghij1234]', platform: 'android' };
    expect(registerPushDeviceSchema.parse(ok)).toMatchObject({ deviceName: null });
    expect(registerPushDeviceSchema.safeParse({ ...ok, token: 'fcm:abc' }).success).toBe(false);
    expect(registerPushDeviceSchema.safeParse({ ...ok, platform: 'web' }).success).toBe(false);
  });

  it('takes each category once', () => {
    const p = (category: string) => ({ category, pushEnabled: false });
    expect(notificationPreferencesSchema.safeParse({ preferences: [p('APPROVALS')] }).success).toBe(
      true,
    );
    expect(
      notificationPreferencesSchema.safeParse({ preferences: [p('APPROVALS'), p('APPROVALS')] })
        .success,
    ).toBe(false);
    expect(notificationPreferencesSchema.safeParse({ preferences: [p('ADS')] }).success).toBe(
      false,
    );
  });
});
