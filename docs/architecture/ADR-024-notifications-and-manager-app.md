# ADR-024: Notification inbox, push and the manager app (Phase 14b)

- **Status:** Accepted (owner decisions 2026-12-25)
- **Date:** 2026-12-25
- **Deciders:** project owner, engineering

## Context

Phase 14a (ADR-023) shipped the employee app. Phase 14b adds what managers and employees need
to act from the phone: approvals, a notification inbox with push, timesheets, goals, surveys,
helpdesk and the HR assistant. Before it, the platform sent e-mail only (invitations, password
reset); nothing told a manager that a request was waiting.

Owner decisions:

- **One inbox for web and mobile:** a bell in the web header and an Inbox tab in the app read the
  same server-side notifications.
- **Push through the Expo push service** (decided with Phase 14).
- **Minimal push text:** a push shows a short fixed phrase ("Leave request waiting for your
  approval"); no names, amounts, dates or reasons. Details are shown only inside the apps after
  sign-in.
- **Events: approvals and my requests:** items waiting for my approval (leave, attendance
  correction, expense claim, trip, timesheet, workflow step, resignation), decisions on my
  requests, letters to accept, helpdesk replies and assignments, and surveys and reviews assigned
  to me.
- **Per-category push switch:** the inbox always records everything; each person can turn push
  off per category.

## Decision

### Data model (migration `20261226000000_notifications`)

- `notifications` — one row per recipient membership: `category` (`APPROVALS`, `REQUESTS`,
  `DOCUMENTS`, `HELPDESK`, `TASKS`), `type` (e.g. `approval.requested`, `request.decided`),
  `title` (≤ 120, the push text, never personal details), `body` (≤ 500, in-app detail), `link`
  (web path), `entity_type`/`entity_id`, `read_at`, and push state (`push_state` `PENDING` →
  `SENT` / `SKIPPED` / `FAILED`, `push_attempts`, `pushed_at`).
  - Content is immutable: the app role may update only `read_at` and the push columns, and may
    not delete. Recipients are memberships, so a person in two organizations has two inboxes.
  - CHECKs: non-blank title, link starts with `/`, entity type and id both or neither, `SENT`
    requires `pushed_at`.
- `push_devices` — Expo push token per membership (`ios`/`android`, optional device name,
  `last_seen_at`), unique per organization and token; the token must look like
  `ExponentPushToken[…]`. `app.release_push_token()` (security definer) removes the same token
  from other memberships and organizations when a phone is registered, so a shared phone only
  receives pushes for the account signed in last.
- `notification_preferences` — `(membership, category) → push_enabled`; a missing row means on.
- All three tables have `organization_id` and the tenant RLS policy.

### Producing notifications

- `NotificationsService.notify(tx, …)` is called inside the producer's transaction, so a
  notification exists exactly when the change it reports was committed. Recipients can be given as
  memberships or employees (an employee without a sign-in gets nothing). The acting person is
  never notified of their own action, and only `ACTIVE` memberships receive notifications.
- **Approvals** (`APPROVALS`): when a module uses its built-in approver (no active workflow
  definition, ADR-018), the module notifies that approver; when the workflow engine routes the
  request, the engine notifies the assignees of each new step and the target of an escalation.
  The link opens the matching inbox (`/me/approvals`, `/expenses/approvals`, `/travel/requests`,
  `/timesheets`, `/separation/resignations`, or `/me/approval-tasks` for workflow steps).
- **Decisions** (`REQUESTS`): leave, attendance correction, expense claim (manager, finance,
  paid), trip, timesheet and resignation decisions notify the requester.
- **Documents:** the next employee signer of a letter. **Helpdesk:** replies to the requester,
  requester replies to the assignee, assignment and resolution. **Tasks:** a launched review
  cycle notifies each reviewer; a published survey notifies its audience.

### Delivery (transactional outbox)

- New rows start `PENDING`. `notify` queues a BullMQ job per organization (`push-<org>`, 2 s
  delay, so a burst becomes one delivery); a scheduler sweep every 60 s picks up organizations
  with rows pending between 30 s and 1 day old (`app.tenants_with_pending_push()`), which covers
  lost jobs and retries.
- The worker claims up to 500 rows with `FOR UPDATE SKIP LOCKED` and increments `push_attempts`,
  then calls Expo **outside any transaction** in batches of 100 (15 s timeout, optional
  `EXPO_ACCESS_TOKEN`). Claims are safe with several API instances.
- `SKIPPED` when push is turned off (`PUSH_PROVIDER=disabled`), the person has no phone, or the
  category is switched off. `SENT` on an accepted ticket. Expo's `DeviceNotRegistered` deletes the
  device. `FAILED` when every device refused the message, or after 3 attempts with transport
  errors; until then the row stays `PENDING` for the sweep.
- The push message: title "HRM Platform", body = the notification title, data =
  `{ notificationId, category, link, entityType, entityId }` (identifiers only).

### API (`/api/v1/me`, any signed-in member)

- `GET notifications` (cursor `before`, `limit` 1–50, `unread`), `GET notifications/unread-count`,
  `POST notifications/:id/read`, `POST notifications/read-all`.
- `GET|PUT notification-preferences` (one entry per category).
- `GET|POST push-devices`, `POST push-devices/unregister`.

### Web

- Header bell with the unread count (polled every 60 s and on focus); the menu loads the latest
  items only when opened. Opening an item marks it read and goes to its link.
- `/notifications`: all items with "Unread only" and "Load older", "Mark all read", and the push
  switches per category (push goes to the mobile app).

### Mobile

- Tabs: **Home**, **Attendance**, **Leave**, **Inbox** (unread badge), **More**. Payslips move to
  More, with a shortcut on Home.
- **Approvals:** one list merging workflow steps, leave, attendance corrections, team expense
  claims, trips and timesheets, oldest first, with approve and reject (a reason is required to
  reject). Decisions need a connection.
- **Timesheet** (log hours to my open projects, save, submit), **Goals** (progress and check-ins),
  **Surveys** (answer open surveys), **Helpdesk** (my tickets, raise, reply; internal notes are
  never shown), **HR assistant** (ADR-020, when the organization has it on), **Notification
  settings**.
- **Push:** `expo-notifications` 58.1.11 (pinned exactly: 58.1.12 was 9 days old). The phone
  registers on sign-in when notifications are already allowed, and from Notification settings
  otherwise. An Expo push token needs the EAS project id (`expo.extra.eas.projectId` or
  `EXPO_PUBLIC_EAS_PROJECT_ID`); without it the app says push is not set up and the inbox works
  as before. Before sign-out the token is unregistered while the session still works. Tapping a
  push marks it read and opens the screen for it (approvals, leave, attendance, the claim, the
  ticket, the survey, documents, timesheet) or the inbox. Foreground pushes show a banner and
  refresh the inbox.
- Inbox, approvals, timesheets, talent, helpdesk and assistant data are **not** in the offline
  cache (ADR-023 allowlist unchanged).

## Assumptions (the owner may override)

1. In-app bodies may include the requester's name and dates; only the push text is kept free of
   personal details.
2. Notifications are kept indefinitely for now (no retention purge yet).
3. Finance and payroll queues (claims awaiting finance, payments) are not notified; their teams
   work from the queue screens.
4. A shared phone receives pushes only for the account that registered it last.

## Consequences

- Every approval-producing module now depends on `NotificationsService` (a global module).
- Push needs a development or store build with an EAS project id; it cannot be tested in Expo
  Go. Integration tests run against a local stand-in for the Expo service.
- Carried forward: Expo push receipts are not polled (a ticket counts as sent); no retention
  purge; finance-queue notifications; mobile E2E (Maestro) still needs an emulator image.
