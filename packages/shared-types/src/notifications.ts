/** Notification inbox and push (Phase 14b, ADR-024). */

export const NOTIFICATION_CATEGORIES = [
  'APPROVALS',
  'REQUESTS',
  'DOCUMENTS',
  'HELPDESK',
  'TASKS',
  'ATTENDANCE',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const NOTIFICATION_CATEGORY_LABELS: Record<NotificationCategory, string> = {
  APPROVALS: 'Waiting for my approval',
  REQUESTS: 'Decisions on my requests',
  DOCUMENTS: 'Letters to accept',
  HELPDESK: 'Helpdesk replies',
  TASKS: 'Surveys and reviews',
  ATTENDANCE: 'Attendance and time-off reminders',
};

export interface NotificationItem {
  id: string;
  category: NotificationCategory;
  /** e.g. `approval.requested`, `request.decided`, `helpdesk.reply`. */
  type: string;
  /** Short text without personal details (also the push text). */
  title: string;
  /** Detail shown only inside the apps. */
  body: string | null;
  /** Web path that opens the item. */
  link: string | null;
  entityType: string | null;
  entityId: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationPage {
  items: NotificationItem[];
  /** Pass as `before` for the next (older) page; null at the end. */
  nextCursor: string | null;
  unread: number;
}

export interface NotificationPreferenceItem {
  category: NotificationCategory;
  label: string;
  pushEnabled: boolean;
}

export interface PushDeviceItem {
  id: string;
  platform: 'ios' | 'android';
  deviceName: string | null;
  lastSeenAt: string;
}
