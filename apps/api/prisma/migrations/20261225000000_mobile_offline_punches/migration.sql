-- Phase 14a (ADR-023): offline clock-in from the mobile app.
-- A punch captured offline keeps the device time in punched_at; created_at is when it arrived.

ALTER TABLE "time_settings"
  ADD COLUMN "offline_punch_max_hours" SMALLINT NOT NULL DEFAULT 12;

ALTER TABLE "time_settings"
  ADD CONSTRAINT "time_settings_offline_punch_max_hours_check"
  CHECK ("offline_punch_max_hours" BETWEEN 0 AND 72);

ALTER TABLE "attendance_punches"
  ADD COLUMN "client_punch_id" UUID,
  ADD COLUMN "captured_offline" BOOLEAN NOT NULL DEFAULT false;

-- Only mobile punches can be captured offline, and they always carry their idempotency key.
ALTER TABLE "attendance_punches"
  ADD CONSTRAINT "attendance_punches_offline_check"
  CHECK (NOT "captured_offline" OR ("source" = 'MOBILE' AND "client_punch_id" IS NOT NULL));

CREATE UNIQUE INDEX "attendance_punches_organization_id_client_punch_id_key"
  ON "attendance_punches"("organization_id", "client_punch_id");
