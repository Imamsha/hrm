# ADR-023: Mobile employee app (Phase 14a)

- **Status:** Accepted (owner decisions 2026-12-25)
- **Date:** 2026-12-25
- **Deciders:** project owner, engineering

## Context

Phase 14 completes the React Native app. Before it, the app (Expo SDK 58, Expo Router) had sign-in
with MFA, a home screen, clock-in without location, a read-only profile and system status. The
owner split the phase:

- **14a (this ADR):** the employee app: attendance with location, QR and an offline queue; leave;
  payslips; expenses with the camera; documents; profile; an offline read cache; app security.
- **14b:** manager approvals, a notification inbox, push through the Expo push service,
  timesheets, goals, surveys, helpdesk and the AI assistant.

Owner decisions: offline = **read cache plus queued clock-in**; optional **biometric / device-PIN
app lock**. The app uses the existing REST API; it never gets a separate backend.

## Decision

### Navigation and screens

- Expo Router tabs: **Home**, **Attendance**, **Leave**, **Pay** (payslips), **More** (expenses,
  documents, profile, security, system status). Each tab and action appears only with its
  permission (`attendance.self.use`, `employees.self.access`), as on the web.
- Native components built from the shared design tokens (ADR-005); no web components.

### Attendance

- **Location:** captured with `expo-location` only when the organization requires it, at the
  moment of the punch (foreground permission, never in the background). Without that setting the
  app sends no location.
- **QR:** the kiosk's rotating QR code is scanned with `expo-camera` and sent as `qrToken`. QR
  punches need a connection (the token expires in seconds).
- **Offline queue:** when the phone is offline, a clock-in is saved on the phone with a client id,
  its direction and the device time, and sent when the connection returns.
  - API: `POST /me/attendance/punches` accepts `clientPunchId` (idempotency key) and `capturedAt`
    (mobile only, explicit direction, no QR). A retry with the same id is recorded once; another
    employee reusing the id gets 409.
  - The organization sets how old a queued punch may be (`offlinePunchMaxHours`, default 12,
    0 = off, at most 72). Older punches are refused with a request to ask for a regularization;
    punches more than 2 minutes in the future are refused.
  - The punch is stored with `captured_offline = true`: `punched_at` is the device time and
    `created_at` the arrival time, so HR can see both. Migration
    `20261225000000_mobile_offline_punches` adds the columns, a CHECK (only mobile punches with a
    client id can be offline) and a unique index on `(organization_id, client_punch_id)`.
  - The queue lives in the OS keystore (`expo-secure-store`), holds at most 8 punches (keystore
    values are kept small), belongs to the signed-in user and is cleared on sign-out. Punches are
    sent oldest first; network errors, 5xx, 401 and 429 keep them queued, and a punch the server
    refuses (other 4xx) leaves the queue with its reason shown.
  - An online punch whose request fails with a network error is queued **with the same
    `clientPunchId`**, so if the request did reach the server the replay is recognised, not
    recorded twice.

### Offline read cache

- TanStack Query persists **an allowlist** of queries to AsyncStorage: today's attendance and the
  month, leave balances and requests, and the expense claim list. Offline, screens show what was
  last loaded with an "offline" banner.
- **Never cached on the phone:** payslips, salary, bank and statutory details, documents and the
  profile. They need a connection.
- The cache is keyed to the user, kept at most 7 days and deleted on sign-out.

### App security

- Unchanged: the refresh token stays in the OS keystore; the access token only in memory.
- The last session (name, e-mail, roles, permissions — no tokens) is kept in AsyncStorage so the
  app opens offline (the keystore is meant for small secrets, and a session with many permissions
  can exceed its value size). Only a definitive 401 on refresh ends the session; a network error
  opens the cached session read-only and refreshes when the connection returns.
- **Optional app lock** (Security screen): after the app has been in the background for more than
  30 seconds, or on start, it asks for biometrics or the device PIN (`expo-local-authentication`,
  device fallback allowed). It can be turned on only when the device has biometrics or a passcode.
  Five failed attempts sign the user out.
- **Sensitive screens** (payslips, documents, bank details) block screenshots and screen
  recording (`expo-screen-capture`; on Android this also blanks the app-switcher thumbnail). A
  cover hides the app whenever it is not active while the app lock is on or a sensitive screen is
  open (the iOS switcher snapshot).
- **Permissions** are declared with their purpose (camera: kiosk QR and receipts; location: at a
  punch when required; photos: receipts; Face ID: unlock). Storage and microphone permissions are
  blocked on Android — receipts come from the system photo picker and files are shared from the
  app's cache.

### Files

- Payslip PDFs and documents are downloaded with the access token into the app's cache directory,
  opened with the system share sheet (`expo-sharing`) and deleted afterwards.
- Receipt photos are taken with `expo-image-picker` (camera or library), compressed (JPEG quality
  0.7) and uploaded as multipart to the existing receipt endpoint (`@hrm/api-client` now passes
  `FormData` bodies through).

## Assumptions (the owner may override)

1. Location is collected only when the organization requires it, and only at the moment of a punch.
2. Queued punches are accepted for 12 hours by default; the organization can change or disable it.
3. Payslips, documents and personal details are never stored on the phone.
4. The app lock is optional per user (off by default) with a 30-second grace period.
5. QR clock-in needs a connection.

## Consequences

- One backend change (offline punches); everything else uses existing endpoints.
- New native modules require a development build (`expo prebuild` / EAS); Expo Go is not
  supported for camera, biometrics and screen capture in release form.
- Mobile E2E with Maestro needs an Android emulator image and a development build; component tests
  cover the screens with the native modules mocked at the boundary (`jest.setup.ts`).
- Typed routes (`.expo/types`) are generated by Metro and not committed; `typecheck` regenerates
  them first (`scripts/typed-routes.cjs`) so links are checked against the routes that exist.
