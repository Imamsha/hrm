# ADR-025: Conflict-safe leave, work from home, office location and reminders

- **Status:** Accepted (owner request 2026-12-27); defaults below may be overridden by the owner
- **Date:** 2026-12-27
- **Deciders:** project owner, engineering

## Context

Leave requests refused overlaps with a check before the insert, so two simultaneous requests could
both pass. There was no work-from-home (WFH) request. Punches could be repeated from two devices,
nothing stopped clocking in on approved leave, and a stored location was never compared with an
office. Nothing reminded anyone about waiting approvals, coming time off or missed punches.

## Decision

### Half-day slots

A day has two slots, first and second half. A pending or approved leave or WFH request holds every
slot in its period, weekly offs and holidays inside it included. No slot of an employee can be held
twice.

| New request over                              | Result                                    |
| --------------------------------------------- | ----------------------------------------- |
| Pending or approved leave or WFH, shared half | 409, naming the existing record           |
| The other half of the same day, adjacent days | allowed                                   |
| Rejected or cancelled requests                | allowed; their dates are free             |
| Leave on a day with recorded punches          | 409 for a full day; a half day is allowed |
| WFH on a day with office (QR/biometric) punch | 409                                       |
| WFH only on holidays or weekly offs           | 400, naming the days                      |
| WFH spanning holidays or weekly offs          | allowed; those days are not counted       |

- **Database (authoritative):** triggers copy each open request into `time_claims`, whose
  `EXCLUDE USING gist (employee_id WITH =, slots WITH &&)` makes overlap impossible for any writer.
  The app role can only read that table.
- **API:** services take a per-employee transaction lock, then check, so the normal answer is a 409
  that names the clashing record (`LEAVE_CONFLICT`, `WFH_CONFLICT`, `ATTENDANCE_CONFLICT`). The
  constraint covers what the lock cannot.
- **Approval checks again**, because attendance may have been recorded since the request.
- **Changing** a pending request excludes itself from the check and restarts its approval. Decided
  requests are not edited: cancel and apply again, so history stays.
- **Retries:** `clientRequestId` returns the first request instead of a second one.

### Work from home

Shares the leave permissions, reporting line and workflow engine (process `WFH_REQUEST`).
Employees ask for today or later; HR can also record past days. Approval does not mark anyone
present: people still clock in. A full WFH day accepts web and mobile punches as `WFH`, stores no
location, and refuses office (QR) punches.

### Punches

- The work day comes from the shift window, so a night shift is one day.
- The same direction twice in a row in a work day is refused with the time of the first; a punch
  without a direction within 60 seconds of the last is treated as a repeat. A trigger repeats the
  60-second rule for concurrent writers.
- `clientPunchId` makes retries and offline sync idempotent.
- Full-day approved leave refuses every punch and correction, whatever the source.

### Office location

- The office is the **location of the employee's branch**; nothing new is assigned. A location may
  set its own radius and permitted methods (web, mobile, QR); otherwise the organization's radius
  applies.
- Off by default (`geofence_enabled`). When on, web and mobile punches need a position that is
  present, valid, recent (120 s) and accurate enough (100 m), inside the radius (200 m). Each
  problem has its own message.
- Offline punches are checked against the time they were captured.
- Coordinates, distance and accuracy are returned only to the employee and to holders of
  `attendance.record.manage`. Others see "at the office" or "from home".
- Exceptions are the existing audited ones: a manual punch, an approved correction, or WFH.

### Reminders

A job runs every 15 minutes for each organization with reminders on. It writes through the
existing notification inbox (push follows each person's switches) and, only if the organization
turns it on, e-mail.

| Reminder           | To                              | When                               |
| ------------------ | ------------------------------- | ---------------------------------- |
| Request waiting    | current approver, or HR if none | after 24 h, then daily, at most 3  |
| Time off is coming | the employee, and their manager | 1 day before approved leave or WFH |
| Missed clock-in    | the employee                    | 60 min after the shift starts      |
| Missing clock-out  | the employee                    | the next day                       |

- Daily reminders go out from 09:00 to 21:00 in the recipient's time zone.
- `reminder_deliveries` has one unique key per recipient and occasion, written with the
  notification, so overlapping runs send once.
- Each run reads current state: decided, cancelled or corrected items are no longer selected, and
  deciding a request marks its "waiting" notice read.
- Attendance reminders are sent only in organizations that recorded a punch in the last 14 days.

## Consequences

- A repeated leave overlap is now **409** (was 400), and a direction-less repeat within a minute is
  refused instead of toggling to "out".
- The migration fails if existing open requests already overlap; it does not change them.
- A phone can fake its position. The check stops mistakes, not a determined person; use the kiosk
  QR code where that matters.
- A kiosk at another branch is accepted, because people travel between offices.
