-- Phase 14b: notification inbox, push devices and preferences (ADR-024).

-- CreateEnum
CREATE TYPE "notification_category" AS ENUM ('APPROVALS', 'REQUESTS', 'DOCUMENTS', 'HELPDESK', 'TASKS');

-- CreateEnum
CREATE TYPE "push_state" AS ENUM ('PENDING', 'SENT', 'SKIPPED', 'FAILED');

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "category" "notification_category" NOT NULL,
    "type" VARCHAR(60) NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "body" VARCHAR(500),
    "link" VARCHAR(300),
    "entity_type" VARCHAR(40),
    "entity_id" UUID,
    "read_at" TIMESTAMPTZ(6),
    "push_state" "push_state" NOT NULL DEFAULT 'PENDING',
    "push_attempts" SMALLINT NOT NULL DEFAULT 0,
    "pushed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "push_devices" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "token" VARCHAR(200) NOT NULL,
    "platform" VARCHAR(10) NOT NULL,
    "device_name" VARCHAR(100),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "category" "notification_category" NOT NULL,
    "push_enabled" BOOLEAN NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("membership_id","category")
);

-- CreateIndex
CREATE INDEX "notifications_organization_id_membership_id_created_at_idx" ON "notifications"("organization_id", "membership_id", "created_at");

-- CreateIndex
CREATE INDEX "notifications_organization_id_membership_id_read_at_idx" ON "notifications"("organization_id", "membership_id", "read_at");

-- CreateIndex
CREATE INDEX "notifications_push_state_created_at_idx" ON "notifications"("push_state", "created_at");

-- CreateIndex
CREATE INDEX "push_devices_organization_id_membership_id_idx" ON "push_devices"("organization_id", "membership_id");

-- CreateIndex
CREATE UNIQUE INDEX "push_devices_organization_id_token_key" ON "push_devices"("organization_id", "token");

-- CreateIndex
CREATE INDEX "notification_preferences_organization_id_membership_id_idx" ON "notification_preferences"("organization_id", "membership_id");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_membership_id_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_organization_id_membership_id_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_organization_id_membership_id_fkey" FOREIGN KEY ("organization_id", "membership_id") REFERENCES "memberships"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Integrity
-- ---------------------------------------------------------------------------------------------
ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_title_check" CHECK (length(btrim("title")) > 0),
  ADD CONSTRAINT "notifications_link_check" CHECK ("link" IS NULL OR "link" LIKE '/%'),
  ADD CONSTRAINT "notifications_entity_check" CHECK (("entity_type" IS NULL) = ("entity_id" IS NULL)),
  ADD CONSTRAINT "notifications_push_check" CHECK (
    "push_attempts" >= 0 AND ("push_state" <> 'SENT' OR "pushed_at" IS NOT NULL));
ALTER TABLE "push_devices"
  ADD CONSTRAINT "push_devices_platform_check" CHECK ("platform" IN ('ios', 'android')),
  -- Expo push tokens only: other providers' tokens are never stored.
  ADD CONSTRAINT "push_devices_token_check" CHECK ("token" ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,180}\]$');

DO $$
BEGIN
  EXECUTE 'CREATE TRIGGER notification_preferences_set_updated_at BEFORE UPDATE ON public.notification_preferences FOR EACH ROW EXECUTE FUNCTION app.set_updated_at()';
END
$$;

-- ---------------------------------------------------------------------------------------------
-- A push token identifies one phone. When a member registers it, every other registration of the
-- same token is removed, in any organization, so a phone handed to someone else (or signed in
-- to another organization) never receives the previous member's notifications. The caller
-- proves possession of the token; the function only deletes, and returns how many rows.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.release_push_token(p_token text, p_membership_id uuid)
  RETURNS integer
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM public.push_devices WHERE token = p_token AND membership_id <> p_membership_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- Sweep: tenants with notifications still waiting for push (missed by the immediate job).
CREATE OR REPLACE FUNCTION app.tenants_with_pending_push()
  RETURNS SETOF uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT DISTINCT n.organization_id FROM public.notifications n
  WHERE n.push_state = 'PENDING' AND n.created_at > now() - interval '1 day'
    AND n.created_at < now() - interval '30 seconds'
$$;

-- ---------------------------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notifications', 'push_devices', 'notification_preferences'] LOOP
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
    -- Content is fixed once written: only the read and push columns can change.
    REVOKE UPDATE, DELETE, TRUNCATE ON "notifications" FROM hrm_app;
    GRANT UPDATE ("read_at", "push_state", "push_attempts", "pushed_at") ON "notifications" TO hrm_app;
    REVOKE TRUNCATE ON "push_devices", "notification_preferences" FROM hrm_app;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO hrm_app;
  END IF;
END
$$;
