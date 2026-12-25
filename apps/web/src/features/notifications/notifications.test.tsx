import type { NotificationItem, NotificationPage } from '@hrm/shared-types';
import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok, renderAt, signInAs, signOutForTest, stubFetch } from '@/test/utils';
import { when } from './notifications-api';

afterEach(() => {
  vi.unstubAllGlobals();
  signOutForTest();
});

const item = (over: Partial<NotificationItem> = {}): NotificationItem => ({
  id: '0195f1d2-0000-7000-8000-0000000000a1',
  category: 'APPROVALS',
  type: 'approval.requested',
  title: 'Leave request waiting for your approval',
  body: 'Ravi Kumar',
  link: '/me/approvals',
  entityType: 'LEAVE_REQUEST',
  entityId: '0195f1d2-0000-7000-8000-0000000000b1',
  readAt: null,
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  ...over,
});

const older = item({
  id: '0195f1d2-0000-7000-8000-0000000000a2',
  category: 'REQUESTS',
  type: 'request.decided',
  title: 'Your expense claim was approved by your manager',
  body: null,
  link: '/expenses',
  readAt: '2026-12-20T10:00:00.000Z',
  createdAt: '2026-12-01T10:00:00.000Z',
});

const page = (
  items: NotificationItem[],
  nextCursor: string | null,
  unread = 1,
): NotificationPage => ({
  items,
  nextCursor,
  unread,
});

const prefs = [
  { category: 'APPROVALS', label: 'Waiting for my approval', pushEnabled: true },
  { category: 'HELPDESK', label: 'Helpdesk replies', pushEnabled: true },
];

describe('notification bell', () => {
  it('shows the unread count, opens the latest items and marks one read when opened', async () => {
    signInAs(['employees.self.access']);
    const user = userEvent.setup();
    const calls = stubFetch((c) => {
      if (c.url.includes('/me/notifications/unread-count')) return ok({ unread: 3 });
      if (c.method === 'POST' && c.url.includes('/read'))
        return ok(item({ readAt: '2026-12-25T10:00:00.000Z' }));
      if (c.url.includes('/me/notifications')) return ok(page([item(), older], null, 3));
      return ok([]);
    });
    const { router } = renderAt('/overview');
    const bell = await screen.findByRole(
      'button',
      { name: 'Notifications, 3 unread' },
      { timeout: 5000 },
    );
    // Nothing is listed until the menu is opened.
    expect(calls.some((c) => /\/me\/notifications(\?|$)/.test(c.url))).toBe(false);
    await user.click(bell);
    await user.click(await screen.findByText('Leave request waiting for your approval'));
    await waitFor(() => {
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/read'))).toBe(true);
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/me/approvals');
    });
  });

  it('marks everything read', async () => {
    signInAs(['employees.self.access']);
    const user = userEvent.setup();
    const calls = stubFetch((c) => {
      if (c.url.includes('/unread-count')) return ok({ unread: 1 });
      if (c.url.includes('/read-all')) return ok({ updated: 1 });
      if (c.url.includes('/me/notifications')) return ok(page([item()], null));
      return ok([]);
    });
    renderAt('/overview');
    await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    await user.click(await screen.findByRole('button', { name: 'Mark all read' }));
    await waitFor(() => {
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/read-all'))).toBe(true);
    });
  });
});

describe('notifications page', () => {
  it('pages through older items, filters unread and switches push per category', async () => {
    signInAs(['employees.self.access']);
    const user = userEvent.setup();
    const calls = stubFetch((c) => {
      if (c.url.includes('/unread-count')) return ok({ unread: 1 });
      if (c.url.includes('/notification-preferences'))
        return c.method === 'PUT' ? ok([prefs[0], { ...prefs[1], pushEnabled: false }]) : ok(prefs);
      if (c.url.includes('before=')) return ok(page([older], null));
      if (c.url.includes('/me/notifications')) return ok(page([item()], 'cursor-1'));
      return ok([]);
    });
    renderAt('/notifications');
    expect(await screen.findByText('Leave request waiting for your approval')).toBeInTheDocument();
    expect(screen.getByText('Ravi Kumar')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Load older' }));
    expect(
      await screen.findByText('Your expense claim was approved by your manager'),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.url.includes('before=cursor-1'))).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Unread only' }));
    await waitFor(() => {
      expect(calls.some((c) => c.url.includes('unread=true'))).toBe(true);
    });

    const helpdesk = await screen.findByRole('checkbox', { name: 'Helpdesk replies' });
    await user.click(helpdesk);
    await waitFor(() => {
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
        preferences: [{ category: 'HELPDESK', pushEnabled: false }],
      });
    });
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Helpdesk replies' })).not.toBeChecked();
    });
  });
});

describe('when', () => {
  it('reads as relative time, then a date', () => {
    const now = Date.parse('2026-12-25T12:00:00Z');
    expect(when('2026-12-25T11:59:30Z', now)).toBe('Just now');
    expect(when('2026-12-25T11:55:00Z', now)).toBe('5 min ago');
    expect(when('2026-12-25T09:00:00Z', now)).toBe('3 h ago');
    expect(when('2026-12-24T09:00:00Z', now)).toBe('Yesterday');
    expect(when('2026-12-01T09:00:00Z', now)).toMatch(/1/);
  });
});
