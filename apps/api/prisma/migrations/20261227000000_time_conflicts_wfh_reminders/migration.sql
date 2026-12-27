-- Conflict-safe leave, work from home and attendance; office geofence; reminders (ADR-025).

ALTER TYPE "workflow_process" ADD VALUE 'WFH_REQUEST' AFTER 'LEAVE_REQUEST';
ALTER TYPE "notification_category" ADD VALUE 'ATTENDANCE';
CREATE TYPE "punch_work_mode" AS ENUM ('OFFICE', 'WFH', 'UNVERIFIED');

-- ---------------------------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------------------------
ALTER TABLE "time_settings"
  ADD COLUMN "geofence_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "geofence_radius_meters" INTEGER NOT NULL DEFAULT 200,
  ADD COLUMN "location_max_accuracy_meters" INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN "location_max_age_seconds" INTEGER NOT NULL DEFAULT 120,
  ADD COLUMN "wfh_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "reminders_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "reminder_email_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "reminder_hour" SMALLINT NOT NULL DEFAULT 9,
  ADD COLUMN "approval_reminder_hours" SMALLINT NOT NULL DEFAULT 24,
  ADD COLUMN "approval_reminder_max" SMALLINT NOT NULL DEFAULT 3,
  ADD COLUMN "upcoming_reminder_days" SMALLINT NOT NULL DEFAULT 1,
  ADD COLUMN "attendance_reminders_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "missed_punch_after_minutes" SMALLINT NOT NULL DEFAULT 60,
  ADD CONSTRAINT "time_settings_geofence_chk" CHECK (
    "geofence_radius_meters" BETWEEN 25 AND 10000
    AND "location_max_accuracy_meters" BETWEEN 5 AND 5000
    AND "location_max_age_seconds" BETWEEN 10 AND 3600),
  ADD CONSTRAINT "time_settings_reminders_chk" CHECK (
    "reminder_hour" BETWEEN 0 AND 20 AND "approval_reminder_hours" BETWEEN 1 AND 336
    AND "approval_reminder_max" BETWEEN 1 AND 30 AND "upcoming_reminder_days" BETWEEN 0 AND 14
    AND "missed_punch_after_minutes" BETWEEN 5 AND 480);

ALTER TABLE "locations"
  ADD COLUMN "attendance_radius_meters" INTEGER,
  ADD COLUMN "attendance_methods" "punch_source"[] NOT NULL DEFAULT ARRAY[]::"punch_source"[],
  ADD CONSTRAINT "locations_attendance_chk" CHECK (
    ("attendance_radius_meters" IS NULL OR "attendance_radius_meters" BETWEEN 25 AND 10000)
    AND "attendance_methods" <@ ARRAY['WEB', 'MOBILE', 'QR']::"punch_source"[]);

-- ---------------------------------------------------------------------------------------------
-- Punches: the work day they belong to and where they were made. Rows written before this
-- migration keep a null work date (the table is append-only).
-- ---------------------------------------------------------------------------------------------
ALTER TABLE "attendance_punches"
  ADD COLUMN "work_date" DATE,
  ADD COLUMN "work_mode" "punch_work_mode" NOT NULL DEFAULT 'UNVERIFIED',
  ADD COLUMN "distance_meters" INTEGER,
  ADD COLUMN "accuracy_meters" INTEGER,
  ADD COLUMN "located_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "attendance_punches_location_chk" CHECK (
    ("distance_meters" IS NULL OR "distance_meters" >= 0)
    AND ("accuracy_meters" IS NULL OR "accuracy_meters" >= 0)),
  -- Home is private: a work-from-home punch never stores a position.
  ADD CONSTRAINT "attendance_punches_wfh_private_chk" CHECK (
    "work_mode" <> 'WFH' OR ("latitude" IS NULL AND "distance_meters" IS NULL));
CREATE INDEX "attendance_punches_employee_id_work_date_idx" ON "attendance_punches"("employee_id", "work_date");

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
ALTER TABLE "leave_requests" ADD COLUMN "client_request_id" UUID;
CREATE UNIQUE INDEX "leave_requests_organization_id_client_request_id_key"
  ON "leave_requests"("organization_id", "client_request_id");

CREATE TABLE "wfh_requests" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "start_session" "leave_session" NOT NULL DEFAULT 'FULL',
    "end_session" "leave_session" NOT NULL DEFAULT 'FULL',
    "days" DECIMAL(6,2) NOT NULL,
    "reason" VARCHAR(1000),
    "status" "request_status" NOT NULL DEFAULT 'PENDING',
    "approver_employee_id" UUID,
    "requested_by_user_id" UUID,
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "decision_note" VARCHAR(500),
    "client_request_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "wfh_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "wfh_requests_period_chk" CHECK ("end_date" >= "start_date"),
    CONSTRAINT "wfh_requests_days_chk" CHECK ("days" > 0 AND ("days" * 2) = trunc("days" * 2)),
    CONSTRAINT "wfh_requests_decision_chk" CHECK (
      "status" NOT IN ('APPROVED', 'REJECTED') OR "decided_at" IS NOT NULL)
);
CREATE UNIQUE INDEX "wfh_requests_organization_id_client_request_id_key" ON "wfh_requests"("organization_id", "client_request_id");
CREATE INDEX "wfh_requests_organization_id_employee_id_start_date_idx" ON "wfh_requests"("organization_id", "employee_id", "start_date");
CREATE INDEX "wfh_requests_organization_id_status_idx" ON "wfh_requests"("organization_id", "status");
CREATE INDEX "wfh_requests_organization_id_approver_employee_id_status_idx" ON "wfh_requests"("organization_id", "approver_employee_id", "status");
ALTER TABLE "wfh_requests" ADD CONSTRAINT "wfh_requests_organization_id_employee_id_fkey" FOREIGN KEY ("organization_id", "employee_id") REFERENCES "employees"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wfh_requests" ADD CONSTRAINT "wfh_requests_approver_employee_id_fkey" FOREIGN KEY ("approver_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE TRIGGER "wfh_requests_same_tenant" BEFORE INSERT OR UPDATE ON "wfh_requests"
  FOR EACH ROW EXECUTE FUNCTION app.enforce_same_tenant('approver_employee_id', 'employees');
CREATE TRIGGER "wfh_requests_set_updated_at" BEFORE UPDATE ON "wfh_requests"
  FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- Half days held by pending and approved requests, derived from both request tables.
CREATE TABLE "time_claims" (
    "source_type" VARCHAR(10) NOT NULL,
    "source_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "approved" BOOLEAN NOT NULL,
    "slots" int4range NOT NULL,

    CONSTRAINT "time_claims_pkey" PRIMARY KEY ("source_type", "source_id"),
    CONSTRAINT "time_claims_source_chk" CHECK ("source_type" IN ('LEAVE', 'WFH')),
    CONSTRAINT "time_claims_slots_chk" CHECK (NOT isempty("slots")),
    CONSTRAINT "time_claims_no_overlap" EXCLUDE USING gist ("employee_id" WITH =, "slots" WITH &&)
);
CREATE INDEX "time_claims_organization_id_employee_id_idx" ON "time_claims"("organization_id", "employee_id");
ALTER TABLE "time_claims" ADD CONSTRAINT "time_claims_organization_id_employee_id_fkey" FOREIGN KEY ("organization_id", "employee_id") REFERENCES "employees"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "reminder_deliveries" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "dedupe_key" VARCHAR(160) NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "link" VARCHAR(300) NOT NULL,
    "email_pending" BOOLEAN NOT NULL DEFAULT false,
    "email_queued_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reminder_deliveries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "reminder_deliveries_link_chk" CHECK ("link" LIKE '/%')
);
CREATE UNIQUE INDEX "reminder_deliveries_membership_id_dedupe_key_key" ON "reminder_deliveries"("membership_id", "dedupe_key");
CREATE INDEX "reminder_deliveries_organization_id_created_at_idx" ON "reminder_deliveries"("organization_id", "created_at");
ALTER TABLE "reminder_deliveries" ADD CONSTRAINT "reminder_deliveries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "reminder_deliveries" ADD CONSTRAINT "reminder_deliveries_organization_id_membership_id_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Conflict rules
-- ---------------------------------------------------------------------------------------------

-- Two slots per calendar day from 2000-01-01 (morning, afternoon); mirrors `halfDaySlots`.
CREATE FUNCTION app.half_day_slots(p_start date, p_end date, p_start_session leave_session, p_end_session leave_session)
  RETURNS int4range
  LANGUAGE sql
  IMMUTABLE
  SET search_path = pg_catalog, public
AS $$
  SELECT int4range(
    (p_start - DATE '2000-01-01') * 2 + CASE WHEN p_start_session = 'SECOND_HALF' THEN 1 ELSE 0 END,
    (p_end - DATE '2000-01-01') * 2
      + CASE WHEN (CASE WHEN p_start = p_end THEN p_start_session ELSE p_end_session END) = 'FIRST_HALF'
        THEN 1 ELSE 2 END)
$$;

-- Both halves of the day are covered by approved requests of one kind.
CREATE FUNCTION app.day_fully_approved(p_employee uuid, p_source text, p_date date)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT coalesce(range_agg(c.slots), '{}'::int4multirange)
    @> int4range((p_date - DATE '2000-01-01') * 2, (p_date - DATE '2000-01-01') * 2 + 2)
  FROM public.time_claims c
  WHERE c.employee_id = p_employee AND c.source_type = p_source AND c.approved
$$;

-- Everything that touches one employee's time runs one at a time, whatever code path wrote it.
CREATE FUNCTION app.lock_employee_time(p_employee uuid)
  RETURNS void
  LANGUAGE sql
  VOLATILE
AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('employee-time:' || p_employee::text, 0))
$$;

CREATE FUNCTION app.sync_time_claim()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
DECLARE
  v_source text := TG_ARGV[0];
  v_date date;
BEGIN
  PERFORM app.lock_employee_time(NEW.employee_id);
  IF NEW.status NOT IN ('PENDING', 'APPROVED') THEN
    DELETE FROM public.time_claims WHERE source_type = v_source AND source_id = NEW.id;
    RETURN NULL;
  END IF;
  -- time_claims_no_overlap (23P01) rejects any half day already held by another request.
  INSERT INTO public.time_claims (source_type, source_id, organization_id, employee_id, approved, slots)
  VALUES (v_source, NEW.id, NEW.organization_id, NEW.employee_id, NEW.status = 'APPROVED',
    app.half_day_slots(NEW.start_date, NEW.end_date, NEW.start_session, NEW.end_session))
  ON CONFLICT (source_type, source_id) DO UPDATE
    SET approved = EXCLUDED.approved, slots = EXCLUDED.slots;

  IF NEW.status = 'APPROVED' THEN
    SELECT p.work_date INTO v_date FROM public.attendance_punches p
    WHERE p.employee_id = NEW.employee_id AND p.work_date BETWEEN NEW.start_date AND NEW.end_date
      AND (v_source = 'LEAVE' OR p.work_mode = 'OFFICE')
      AND app.day_fully_approved(NEW.employee_id, v_source, p.work_date)
    ORDER BY p.work_date LIMIT 1;
    IF v_date IS NULL AND v_source = 'LEAVE' THEN
      SELECT r.date INTO v_date FROM public.attendance_regularizations r
      WHERE r.employee_id = NEW.employee_id AND r.status = 'APPROVED'
        AND r.date BETWEEN NEW.start_date AND NEW.end_date
        AND app.day_fully_approved(NEW.employee_id, v_source, r.date)
      ORDER BY r.date LIMIT 1;
    END IF;
    IF v_date IS NOT NULL THEN
      RAISE EXCEPTION 'Attendance is already recorded on %', v_date USING ERRCODE = '23P01';
    END IF;
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER "leave_requests_time_claim"
  AFTER INSERT OR UPDATE OF "status", "start_date", "end_date", "start_session", "end_session"
  ON "leave_requests" FOR EACH ROW EXECUTE FUNCTION app.sync_time_claim('LEAVE');
CREATE TRIGGER "wfh_requests_time_claim"
  AFTER INSERT OR UPDATE OF "status", "start_date", "end_date", "start_session", "end_session"
  ON "wfh_requests" FOR EACH ROW EXECUTE FUNCTION app.sync_time_claim('WFH');

CREATE FUNCTION app.guard_attendance_punch()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM app.lock_employee_time(NEW.employee_id);
  IF NEW.work_date IS NULL THEN
    SELECT (NEW.punched_at AT TIME ZONE o.default_timezone)::date INTO NEW.work_date
    FROM public.organizations o WHERE o.id = NEW.organization_id;
  END IF;
  -- A double tap: the same direction again within a minute (devices re-send exact duplicates).
  IF NEW.source IN ('WEB', 'MOBILE', 'QR') AND EXISTS (
    SELECT 1 FROM public.attendance_punches p
    WHERE p.employee_id = NEW.employee_id AND p.direction = NEW.direction
      AND p.source IN ('WEB', 'MOBILE', 'QR')
      AND p.punched_at > NEW.punched_at - interval '60 seconds'
      AND p.punched_at < NEW.punched_at + interval '60 seconds')
  THEN
    RAISE EXCEPTION 'The same punch was already recorded' USING ERRCODE = '23P01';
  END IF;
  IF app.day_fully_approved(NEW.employee_id, 'LEAVE', NEW.work_date) THEN
    RAISE EXCEPTION 'Approved leave covers %', NEW.work_date USING ERRCODE = '23P01';
  END IF;
  IF NEW.work_mode = 'OFFICE' AND app.day_fully_approved(NEW.employee_id, 'WFH', NEW.work_date) THEN
    RAISE EXCEPTION 'Approved work from home covers %', NEW.work_date USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "attendance_punches_guard" BEFORE INSERT ON "attendance_punches"
  FOR EACH ROW EXECUTE FUNCTION app.guard_attendance_punch();

CREATE FUNCTION app.guard_regularization()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
BEGIN
  PERFORM app.lock_employee_time(NEW.employee_id);
  IF NEW.status = 'APPROVED' AND app.day_fully_approved(NEW.employee_id, 'LEAVE', NEW.date) THEN
    RAISE EXCEPTION 'Approved leave covers %', NEW.date USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER "attendance_regularizations_guard" BEFORE INSERT OR UPDATE OF "status", "date"
  ON "attendance_regularizations" FOR EACH ROW EXECUTE FUNCTION app.guard_regularization();

-- Existing requests. The API already refused overlaps, so a clash here means data written
-- another way: stop with the ids instead of choosing which request to keep.
DO $$
DECLARE
  v record;
BEGIN
  SELECT a.id AS a, b.id AS b INTO v
  FROM public.leave_requests a
  JOIN public.leave_requests b ON b.employee_id = a.employee_id AND b.id > a.id
  WHERE a.status IN ('PENDING', 'APPROVED') AND b.status IN ('PENDING', 'APPROVED')
    AND app.half_day_slots(a.start_date, a.end_date, a.start_session, a.end_session)
      && app.half_day_slots(b.start_date, b.end_date, b.start_session, b.end_session)
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Leave requests % and % overlap; cancel one of them before migrating', v.a, v.b;
  END IF;
END
$$;
INSERT INTO "time_claims" ("source_type", "source_id", "organization_id", "employee_id", "approved", "slots")
SELECT 'LEAVE', id, organization_id, employee_id, status = 'APPROVED',
  app.half_day_slots(start_date, end_date, start_session, end_session)
FROM "leave_requests" WHERE status IN ('PENDING', 'APPROVED');

-- ---------------------------------------------------------------------------------------------
-- Reminder sweep: organizations with reminders on (ids only; all work runs under RLS).
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.tenants_with_time_reminders()
  RETURNS SETOF uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT o.id FROM public.organizations o
  LEFT JOIN public.time_settings s ON s.organization_id = o.id
  WHERE o.status = 'ACTIVE' AND o.deleted_at IS NULL AND coalesce(s.reminders_enabled, true)
$$;

-- ---------------------------------------------------------------------------------------------
-- Row-Level Security and grants
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wfh_requests', 'time_claims', 'reminder_deliveries'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (organization_id = app.current_organization_id()) '
      'WITH CHECK (organization_id = app.current_organization_id())',
      t || '_tenant_isolation', t);
  END LOOP;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrm_app') THEN
    -- Claims belong to the triggers; requests are cancelled, never deleted.
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "time_claims" FROM hrm_app;
    REVOKE DELETE, TRUNCATE ON "wfh_requests" FROM hrm_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON "reminder_deliveries" FROM hrm_app;
    GRANT UPDATE ("email_pending", "email_queued_at") ON "reminder_deliveries" TO hrm_app;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO hrm_app;
  END IF;
END
$$;
