# Project status

_Last updated: 2026-12-25_

## Current phase

**Phase 14a — mobile employee app: built and verified locally, awaiting owner review.** Design:
[ADR-023](docs/architecture/ADR-023-mobile-employee-app.md). Not committed yet.

- Phases 01–13: approved and pushed (Phase 13 = `6d61270`); CI not checked from this machine (no
  `gh` CLI).
- Owner decisions for 14: split into 14a (employee app) and 14b (manager app, notifications and
  push); push through the Expo push service (14b); offline read cache plus queued clock-in;
  optional biometric / device-PIN app lock.

**Next phase (after approval):** Phase 14b — manager app, notification inbox and push.

## Phase 14a verification (2026-12-25)

| Check                                                     | Result                                                                                                                                       |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm turbo run typecheck lint test build` (11 packages)  | ✅ 37/37 tasks (`--concurrency=2`); mobile build = Android bundle via `expo export`                                                          |
| `pnpm format:check`                                       | ✅ clean                                                                                                                                     |
| Unit/component tests                                      | ✅ API 146 · shared-types 3 · validation 108 · api-client 13 · design-tokens 38 · business-rules 146 · ui-web 12 · web 90 · mobile 35 (jest) |
| Integration tests (real Postgres/Redis/S3/Mailpit)        | ✅ 190/190 in 20 files; 1 new for Phase 14a (offline punches in `time.int.test.ts`)                                                          |
| Migrations                                                | ✅ 18 applied to dev and test (`20261225000000_mobile_offline_punches`); no schema drift                                                     |
| Playwright E2E (production build + separate API on :3101) | ✅ 19 passed, 17 skipped by design (mobile duplicates), 0 failed                                                                             |
| Mobile E2E (Maestro)                                      | ⚠️ not run: no Android emulator image or Maestro on this machine                                                                             |

## Phase 14a delivered

- **App structure:** bottom tabs Home, Attendance, Leave, Pay and More, shown by permission;
  screens for the kiosk QR scanner, leave request, payslip detail, expense claims, documents,
  profile, security and system status.
- **Attendance:** clock in/out from the phone; location captured only when the organization
  requires it; scan the kiosk's rotating QR code; **offline clock-in** saved on the phone and
  sent when the connection returns (accepted up to `offlinePunchMaxHours`, default 12, set in
  attendance settings on the web; 0 turns it off); punches sent later are marked "sent later
  (offline)"; this month's days.
- **Leave:** balances, requests (cancel), apply with a server check of days and balance first.
- **Pay:** finalized payslips with earnings and deductions; PDF opened through the share sheet.
- **Expenses:** claims list and detail, new claim with items, receipt photo from the camera or
  the library, submit / cancel.
- **Documents:** letters to accept or decline, my letters, policies to read and acknowledge, my
  records.
- **Offline read cache:** attendance, leave and the claim list stay readable offline for 7 days;
  payslips, documents and personal details are never stored on the phone.
- **App security:** optional biometric / device-PIN lock (30 s grace, 5 failures sign out);
  payslips and documents block screenshots and recording; privacy cover in the app switcher;
  sign-out removes everything the user left on the phone. Permissions are declared with their
  purpose; storage and microphone permissions are blocked.
- **API:** `POST /me/attendance/punches` takes `clientPunchId` (recorded once) and `capturedAt`
  (offline mobile punches); new setting `offlinePunchMaxHours`. `@hrm/api-client` sends
  `FormData` as multipart.
- New dependencies (Expo SDK 58 versions via `expo install`): expo-location, expo-camera,
  expo-local-authentication, expo-screen-capture, expo-image-picker, expo-file-system,
  expo-sharing, expo-crypto, AsyncStorage, NetInfo, @expo/vector-icons, datetimepicker; TanStack
  persist-client and async-storage-persister 5.105.1 (exact).

## Assumptions (recorded in ADR-023; the owner may override)

1. Location is collected only when the organization requires it, and only at the moment of a punch.
2. Queued punches are accepted for 12 hours by default; the organization can change or disable it.
3. Payslips, documents and personal details are never stored on the phone.
4. The app lock is optional per user (off by default) with a 30-second grace period.
5. QR clock-in, leave requests and expense changes need a connection (only clock-ins queue).

## Issues found and fixed during Phase 14a

1. **Shared validation threw instead of reporting:** a blank expense amount (and a non-numeric
   goal progress) reached `toDecimal` because Zod 4 keeps running later checks after a failed
   one. The format checks now abort; the web forms benefit too.
2. An online punch that failed on the network was queued under a new id; if the request had
   reached the server it would have been recorded twice. It now reuses the same id.
3. Queued punches were dropped on 401/429 responses; they are now kept for later.
4. The cached session was planned for the keystore, whose values are size-limited; it moved to
   app storage (no tokens in it).
5. Typed routes are generated only by Metro, so `tsc` checked links against stale routes;
   `typecheck` now regenerates them first.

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
9. Mobile covers the employee self-service of 14a; manager approvals, notifications and push,
   timesheets, goals, surveys, helpdesk and the assistant come in 14b. Mobile E2E (Maestro) has
   not been run; the native features (camera, location, biometrics, screen capture) still need a
   check on a real device or emulator with a development build.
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

## Next recommended task

1. Owner reviews Phase 14a: `pnpm dev`, then open the app in a development build (`npx expo
run:android` with an emulator or device; Expo Go lacks some native modules) with
   `EXPO_PUBLIC_API_BASE_URL` pointing at the API:
   - clock in and out; turn on "location required" on the web and clock in again; scan the kiosk
     QR code (web **Attendance → Kiosk**);
   - switch on airplane mode, clock in, reconnect: the punch is sent and marked offline;
   - apply for leave; open a payslip PDF; create an expense claim, attach a receipt photo,
     submit; accept a letter and acknowledge a policy;
   - **More → Security**: turn on the app lock, send the app to the background for 30 s.
2. Confirm or override the assumptions above.
3. On approval: commit and push Phase 14a, then start Phase 14b.
