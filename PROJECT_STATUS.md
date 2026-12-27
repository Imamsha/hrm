# Project status

_Last updated: 2026-12-27_

## Current phase

**Phase 14b — manager app, notification inbox and push: complete and verified locally, awaiting
owner approval.** Design: [ADR-024](docs/architecture/ADR-024-notifications-and-manager-app.md).

- Phases 01–14a: approved and pushed (14a as `858e5da`); CI not checked from this machine (no
  `gh` CLI).
- Owner decisions for 14b: one inbox for web (header bell) and mobile; push through the Expo push
  service with minimal text (no personal details); events = approvals waiting for me, decisions on
  my requests, letters to accept, helpdesk replies, surveys and reviews assigned to me; push can
  be switched off per category.

**Next phase (after approval):** Phase 15 — integrations and production readiness.

## Between phases (2026-12-27, not committed)

- **Demo data:** `pnpm seed:demo` now creates Meridian Demo Pvt Ltd with two branches and linked
  records in every module; `pnpm seed:demo:check` verifies all 16 accounts. See
  [TESTING_GUIDE](docs/TESTING_GUIDE.md#demo-data-for-manual-testing).
- **Branding:** company logo (web, favicon, mobile icon and sign-in) and a green and amber palette
  in `@hrm/design-tokens`; chart colours re-validated.
- **Forms:** `FormGrid` is one column on phones, two from `md`, three from `lg`, everywhere.
- **Expo SDK 58:** updated to 58.1.5 with the package versions `expo install --check` expects, so
  Expo Go 58.0.7 matches. This is newer than the two-week rule in CLAUDE.md; the owner asked for it.
  In development the app finds the API on the computer that serves it. Not tried on a device.
- **Conflict-safe leave, work from home, office location and reminders:**
  [ADR-025](docs/architecture/ADR-025-time-conflicts-wfh-office-location.md). Migration
  `20261227000000_time_conflicts_wfh_reminders` is applied to `hrm` and `hrm_test`. Office
  location checks and reminder e-mails are off until an organization turns them on.
- **UI review:** tables become cards on phones, headers and rows wrap, short tables scroll in their
  own box, cut-off text shows in full on hover. Audited in a browser at 1280, 800 and 390 px; the
  mobile app was checked by its tests and an Android bundle build only.
- **Checks (2026-12-27):** all 22 API integration files, API unit, web, mobile, shared package and
  E2E tests, lint, types and formatting.
- **Known issue:** `POST /separation/cases` with a last working day before today returns 500 (a
  database check) instead of a validation error. Record the separation on the employee first.

## Phase 14b verification (2026-12-25)

| Check                                                     | Result                                                                                                                                                                                                                                             |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm turbo run typecheck lint test build` (11 packages)  | ✅ 37/37 tasks (`--concurrency=2`)                                                                                                                                                                                                                 |
| `pnpm format:check`                                       | ✅ clean                                                                                                                                                                                                                                           |
| Unit/component tests                                      | ✅ API 146 · shared-types 3 · validation 111 · api-client 13 · design-tokens 38 · business-rules 146 · ui-web 12 · web 94 · mobile 50 (jest)                                                                                                       |
| Integration tests (real Postgres/Redis/S3/Mailpit)        | ✅ 200/200 in 21 files; 10 new in `notifications.int.test.ts`. In the full run `projects.int.test.ts` timed out in its 60 s setup hook while the machine was loaded (the run took 569 s against 275 s earlier); re-run alone it passed 7/7 in 15 s |
| Migrations                                                | ✅ 19 applied to dev and test (`20261226000000_notifications`); no schema drift                                                                                                                                                                    |
| Playwright E2E (production build + separate API on :3101) | ✅ 19 passed, 17 skipped by design (mobile duplicates), 0 failed                                                                                                                                                                                   |
| Real push to a phone                                      | ⚠️ not tried: needs an EAS project id and a development build; delivery is tested against a local stand-in for the Expo service                                                                                                                    |
| Mobile E2E (Maestro)                                      | ⚠️ not run: no Android emulator image or Maestro on this machine                                                                                                                                                                                   |

## Phase 14b delivered

- **Notification inbox (API):** three tenant tables with RLS (`notifications`, `push_devices`,
  `notification_preferences`); notifications are written inside the producing transaction; the
  acting person is never notified and only active members are. Notification text cannot be
  edited or deleted by the app's database role.
- **Producers:** leave, attendance corrections, expense claims (manager, finance, paid), trips,
  timesheets and resignations notify the approver (built-in approver or each workflow step,
  escalations included) and then the requester on the decision; letters to accept; helpdesk
  replies, assignment and resolution; review cycles and surveys.
- **Push:** outbox delivered by a BullMQ job per organization plus a 60 s sweep, to the Expo push
  service in batches of 100; muted categories and members without a phone are skipped; 3
  attempts; unregistered phones are removed. The push shows "HRM Platform" and a fixed phrase only.
  New settings: `PUSH_PROVIDER`, `EXPO_PUSH_URL`, `EXPO_ACCESS_TOKEN`.
- **Web:** header bell with unread count and latest items; `/notifications` page with unread
  filter, older pages, mark all read and push switches per category.
- **Mobile:** Inbox tab with a badge (Pay moved into More, with a Home shortcut); Approvals screen
  merging workflow steps, leave, attendance corrections, team claims, trips and timesheets
  (reject needs a reason); Timesheet; Goals with check-ins; Surveys; Helpdesk (raise, reply);
  HR assistant; Notification settings. Push registration with `expo-notifications` 58.1.11, token
  released before sign-out; tapping a push opens its screen.

## Assumptions (recorded in ADR-024; the owner may override)

1. In-app details may include the requester's name and dates; only push text is kept free of
   personal details.
2. Notifications are kept indefinitely for now (no retention purge).
3. Finance and payroll queues are not notified; they work from their queue screens.
4. A shared phone gets pushes only for the account that registered it last.
5. Trips, resignations, performance reviews and document generation stay on the web; their
   notifications open the inbox on mobile.

## Issues found and fixed during Phase 14b

1. **Approval links:** all approval notifications first pointed to the workflow inbox, which does
   not list requests handled by the built-in approver. Each process now links to its own inbox;
   only workflow steps go to `/me/approval-tasks`.
2. **Push routing on the phone:** the push payload had no category, so a leave approval and a
   leave decision opened the same screen. The category (no personal data) is now included.
3. **Test isolation:** every integration test app runs a notifications worker on the shared Redis
   queue, and the ones with push turned off took the notifications test's jobs. That test now
   uses its own Redis database and checks the exact row it created.
4. `expo install` picked `expo-notifications` 58.1.12, published 9 days earlier; it is pinned to
   58.1.11 under the two-week rule.

## Known issues and risks

1. **Payroll calculations must be validated by a qualified payroll professional before production
   use** (master rules). The engines are tested with fictional values only.
2. Payroll runs are calculated synchronously in one transaction (5-minute limit); very large
   organizations will need batched background calculation (BullMQ).
3. Arrears for a past month whose revision also started mid-month are approximated.
4. Large organizations can exceed the analytics in-memory limits (they get a clear error asking
   for a narrower range); SQL pushdown is carried forward.
5. Receipts and documents are not malware-scanned yet (Phase 10/14).
6. Local Node is 22.13.1 (22.22+ or 24 LTS recommended); MinIO was replaced by RustFS.
7. Self-registered owners have no e-mail verification; there are no passkeys.
8. Reference pickers load at most 200 options.
9. Mobile E2E (Maestro) has not been run; the native features (camera, location, biometrics,
   screen capture, push) still need a check on a real device or emulator with a development
   build. Push needs an EAS project id. Expo push receipts are not polled yet.
10. **Local machine:** with little free memory, the gate needs `--concurrency=2` and E2E needs
    `--workers=1` with a pre-started preview. Stopping a background `pnpm start` / `pnpm preview`
    can leave node holding the port. See `docs/TESTING_GUIDE.md`.
11. **AI answers can be wrong.** The assistant cites its sources and tells people to check with
    HR. Limits are soft when two requests arrive at the same moment. Keep `AI_PRICE_*_PER_MTOK`
    in line with your provider prices; cost is an estimate.

## Database migration status

| Migration                                         | dev | test |
| ------------------------------------------------- | --- | ---- |
| 20261116000000_platform_foundation                | ✅  | ✅   |
| 20261116000100_organizations_and_audit            | ✅  | ✅   |
| 20261116010000_identity_access_subscriptions      | ✅  | ✅   |
| 20261116020000_user_scope_policies_without_tenant | ✅  | ✅   |
| 20261117000000_organization_structure             | ✅  | ✅   |
| 20261118000000_employee_management                | ✅  | ✅   |
| 20261119000000_time_attendance_leave              | ✅  | ✅   |
| 20261120000000_recruitment_onboarding             | ✅  | ✅   |
| 20261123000000_india_payroll                      | ✅  | ✅   |
| 20261124000000_expenses_travel_assets             | ✅  | ✅   |
| 20261125000000_performance_learning_engagement    | ✅  | ✅   |
| 20261126000000_clients_projects                   | ✅  | ✅   |
| 20261127000000_workflows_documents                | ✅  | ✅   |
| 20261128000000_helpdesk_separation_compliance     | ✅  | ✅   |
| 20261214000000_ai_platform                        | ✅  | ✅   |
| 20261215000000_ai_features                        | ✅  | ✅   |
| 20261216000000_analytics_reporting                | ✅  | ✅   |
| 20261225000000_mobile_offline_punches             | ✅  | ✅   |
| 20261226000000_notifications                      | ✅  | ✅   |

## Next recommended task

1. Owner reviews Phase 14b with `pnpm dev`:
   - web: as an employee, request leave; as the manager, the header bell shows "Leave request
     waiting for your approval"; open it, approve, and the employee's bell shows the decision;
     switch a category off on `/notifications`;
   - mobile (development build, `EXPO_PUBLIC_API_BASE_URL` set): Inbox tab, More → Approvals
     (approve and reject), Timesheet, Goals, Surveys, Helpdesk, HR assistant;
   - push: create an EAS project (`eas init`), build a development client, turn on push under
     More → Notifications and repeat the leave request.
2. Confirm or override the assumptions above.
3. On approval: commit and push Phase 14b, then start Phase 15.
