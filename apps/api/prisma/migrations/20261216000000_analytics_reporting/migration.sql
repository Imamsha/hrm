-- Phase 13: analytics and reporting (ADR-022).

-- CreateEnum
CREATE TYPE "saved_report_kind" AS ENUM ('REPORT', 'REGISTER');

-- CreateEnum
CREATE TYPE "report_format" AS ENUM ('CSV', 'XLSX', 'PDF');

-- CreateEnum
CREATE TYPE "report_schedule_frequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "report_run_status" AS ENUM ('SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "saved_reports" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "kind" "saved_report_kind" NOT NULL DEFAULT 'REPORT',
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(1000),
    "dataset" VARCHAR(30) NOT NULL,
    "definition" JSONB NOT NULL,
    "chart" JSONB,
    "source_reference" VARCHAR(500),
    "title_block" JSONB,
    "owner_membership_id" UUID NOT NULL,
    "archived_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "saved_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saved_report_shares" (
    "organization_id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saved_report_shares_pkey" PRIMARY KEY ("report_id","role_id")
);

-- CreateTable
CREATE TABLE "report_schedules" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "owner_membership_id" UUID NOT NULL,
    "frequency" "report_schedule_frequency" NOT NULL,
    "weekday" INTEGER,
    "day_of_month" INTEGER,
    "hour" INTEGER NOT NULL,
    "period" VARCHAR(20) NOT NULL,
    "format" "report_format" NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "next_run_at" TIMESTAMPTZ(6),
    "last_run_at" TIMESTAMPTZ(6),
    "archived_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "report_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_schedule_recipients" (
    "organization_id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,

    CONSTRAINT "report_schedule_recipients_pkey" PRIMARY KEY ("schedule_id","membership_id")
);

-- CreateTable
CREATE TABLE "report_runs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "schedule_id" UUID,
    "triggered_by_user_id" UUID,
    "generated_by_user_id" UUID NOT NULL,
    "required_permissions" VARCHAR(100)[],
    "format" "report_format" NOT NULL,
    "period_from" DATE NOT NULL,
    "period_to" DATE NOT NULL,
    "status" "report_run_status" NOT NULL,
    "row_count" INTEGER,
    "storage_key" VARCHAR(300),
    "file_name" VARCHAR(200),
    "size_bytes" INTEGER,
    "error" VARCHAR(500),
    "expires_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "saved_reports_organization_id_kind_archived_at_idx" ON "saved_reports"("organization_id", "kind", "archived_at");

-- CreateIndex
CREATE UNIQUE INDEX "saved_reports_organization_id_id_key" ON "saved_reports"("organization_id", "id");

-- CreateIndex
CREATE INDEX "saved_report_shares_organization_id_role_id_idx" ON "saved_report_shares"("organization_id", "role_id");

-- CreateIndex
CREATE INDEX "report_schedules_organization_id_report_id_idx" ON "report_schedules"("organization_id", "report_id");

-- CreateIndex
CREATE INDEX "report_schedules_active_next_run_at_idx" ON "report_schedules"("active", "next_run_at");

-- CreateIndex
CREATE UNIQUE INDEX "report_schedules_organization_id_id_key" ON "report_schedules"("organization_id", "id");

-- CreateIndex
CREATE INDEX "report_schedule_recipients_organization_id_membership_id_idx" ON "report_schedule_recipients"("organization_id", "membership_id");

-- CreateIndex
CREATE INDEX "report_runs_organization_id_report_id_created_at_idx" ON "report_runs"("organization_id", "report_id", "created_at");

-- CreateIndex
CREATE INDEX "report_runs_organization_id_schedule_id_created_at_idx" ON "report_runs"("organization_id", "schedule_id", "created_at");

-- CreateIndex
CREATE INDEX "report_runs_expires_at_idx" ON "report_runs"("expires_at");

-- AddForeignKey
ALTER TABLE "saved_reports" ADD CONSTRAINT "saved_reports_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_reports" ADD CONSTRAINT "saved_reports_organization_id_owner_membership_id_fkey" FOREIGN KEY ("organization_id", "owner_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_report_shares" ADD CONSTRAINT "saved_report_shares_organization_id_report_id_fkey" FOREIGN KEY ("organization_id", "report_id") REFERENCES "saved_reports"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_report_shares" ADD CONSTRAINT "saved_report_shares_organization_id_role_id_fkey" FOREIGN KEY ("organization_id", "role_id") REFERENCES "roles"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_organization_id_report_id_fkey" FOREIGN KEY ("organization_id", "report_id") REFERENCES "saved_reports"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_organization_id_owner_membership_id_fkey" FOREIGN KEY ("organization_id", "owner_membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedule_recipients" ADD CONSTRAINT "report_schedule_recipients_organization_id_schedule_id_fkey" FOREIGN KEY ("organization_id", "schedule_id") REFERENCES "report_schedules"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedule_recipients" ADD CONSTRAINT "report_schedule_recipients_organization_id_membership_id_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_runs" ADD CONSTRAINT "report_runs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_runs" ADD CONSTRAINT "report_runs_organization_id_report_id_fkey" FOREIGN KEY ("organization_id", "report_id") REFERENCES "saved_reports"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_runs" ADD CONSTRAINT "report_runs_organization_id_schedule_id_fkey" FOREIGN KEY ("organization_id", "schedule_id") REFERENCES "report_schedules"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_runs" ADD CONSTRAINT "report_runs_triggered_by_user_id_fkey" FOREIGN KEY ("triggered_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------------------------
-- Integrity
-- ---------------------------------------------------------------------------------------------
ALTER TABLE "saved_reports"
  ADD CONSTRAINT "saved_reports_dataset_check" CHECK ("dataset" IN (
    'employees', 'attendance', 'leave', 'payroll', 'recruitment', 'expenses', 'helpdesk', 'learning')),
  ADD CONSTRAINT "saved_reports_name_check" CHECK (length(btrim("name")) > 0),
  -- A register must name the rule or form it implements (nothing statutory is pre-loaded).
  ADD CONSTRAINT "saved_reports_register_source_check" CHECK (
    "kind" <> 'REGISTER' OR length(btrim(coalesce("source_reference", ''))) > 0),
  ADD CONSTRAINT "saved_reports_definition_check" CHECK (jsonb_typeof("definition") = 'object');
ALTER TABLE "report_schedules"
  ADD CONSTRAINT "report_schedules_hour_check" CHECK ("hour" BETWEEN 0 AND 23),
  ADD CONSTRAINT "report_schedules_weekday_check" CHECK (
    ("frequency" = 'WEEKLY' AND "weekday" BETWEEN 1 AND 7) OR ("frequency" <> 'WEEKLY' AND "weekday" IS NULL)),
  ADD CONSTRAINT "report_schedules_day_check" CHECK (
    ("frequency" = 'MONTHLY' AND "day_of_month" BETWEEN 1 AND 28) OR ("frequency" <> 'MONTHLY' AND "day_of_month" IS NULL)),
  ADD CONSTRAINT "report_schedules_period_check" CHECK ("period" IN (
    'YESTERDAY', 'LAST_7_DAYS', 'LAST_30_DAYS', 'MONTH_TO_DATE', 'LAST_MONTH', 'LAST_QUARTER', 'YEAR_TO_DATE'));
ALTER TABLE "report_runs"
  ADD CONSTRAINT "report_runs_period_check" CHECK ("period_to" >= "period_from"),
  ADD CONSTRAINT "report_runs_counts_check" CHECK (
    ("row_count" IS NULL OR "row_count" >= 0) AND ("size_bytes" IS NULL OR "size_bytes" >= 0)),
  ADD CONSTRAINT "report_runs_outcome_check" CHECK (
    ("status" = 'SUCCEEDED' AND "storage_key" IS NOT NULL AND "expires_at" IS NOT NULL AND "error" IS NULL)
    OR ("status" = 'FAILED' AND "storage_key" IS NULL AND "error" IS NOT NULL));

-- Runs are append-only; updated_at is maintained by the database.
DO $$
DECLARE
  t text;
BEGIN
  EXECUTE 'CREATE TRIGGER report_runs_append_only BEFORE UPDATE OR DELETE ON public.report_runs FOR EACH ROW EXECUTE FUNCTION app.prevent_mutation()';
  EXECUTE 'CREATE TRIGGER report_runs_no_truncate BEFORE TRUNCATE ON public.report_runs FOR EACH STATEMENT EXECUTE FUNCTION app.prevent_mutation()';
  FOREACH t IN ARRAY ARRAY['saved_reports', 'report_schedules'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Sweeps: ids of tenants with due schedules / recently expired files, and nothing else.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.tenants_with_due_report_schedules()
  RETURNS SETOF uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT s.organization_id FROM public.report_schedules s
  WHERE s.active AND s.archived_at IS NULL AND s.next_run_at <= now()
$$;

-- Files expire after 30 days; the sweep deletes objects whose expiry passed in the last 2 days
-- (the run row itself is append-only and stays).
CREATE OR REPLACE FUNCTION app.tenants_with_expired_report_files()
  RETURNS SETOF uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT r.organization_id FROM public.report_runs r
  WHERE r.storage_key IS NOT NULL AND r.expires_at <= now() AND r.expires_at > now() - interval '2 days'
$$;

-- ---------------------------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'saved_reports', 'saved_report_shares', 'report_schedules', 'report_schedule_recipients',
    'report_runs'
  ] LOOP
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
    REVOKE UPDATE, DELETE, TRUNCATE ON "report_runs" FROM hrm_app;
    REVOKE DELETE, TRUNCATE ON "saved_reports", "report_schedules" FROM hrm_app;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO hrm_app;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Permissions (mirror @hrm/shared-types) and grants for EXISTING organizations' system roles.
-- ---------------------------------------------------------------------------------------------
INSERT INTO "permissions" ("key", "module", "description") VALUES
  ('analytics.dashboard.read', 'analytics', 'Analytics dashboards (each also needs its module''s read permission)'),
  ('reports.report.read',      'reports',   'Run reports shared with one''s roles (as oneself)'),
  ('reports.report.manage',    'reports',   'Build, save, share, export and schedule reports'),
  ('reports.register.manage',  'reports',   'Define regulatory registers (with their source reference)');

INSERT INTO "role_permissions" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", p.key
FROM "roles" r CROSS JOIN (VALUES ('analytics.dashboard.read'), ('reports.report.read'), ('reports.report.manage')) AS p(key)
WHERE r."is_system" AND r."key" IN ('owner', 'admin', 'hr_admin', 'finance');

INSERT INTO "role_permissions" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", 'reports.register.manage'
FROM "roles" r WHERE r."is_system" AND r."key" IN ('owner', 'admin', 'hr_admin');

INSERT INTO "role_permissions" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", 'reports.report.read'
FROM "roles" r WHERE r."is_system" AND r."key" = 'manager';
