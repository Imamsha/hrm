-- Phase 12b: AI features in the modules and workforce insights (ADR-021).
-- No new tables: AI suggestions are never stored; usage is metered in "ai_usage" (Phase 12a).

-- Permission (mirrors @hrm/shared-types) and grants for EXISTING organizations' system roles.
INSERT INTO "permissions" ("key", "module", "description") VALUES
  ('ai.insights.read', 'ai', 'Workforce insights (aggregate figures only) and their AI summary');

INSERT INTO "role_permissions" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", 'ai.insights.read'
FROM "roles" r WHERE r."is_system" AND r."key" IN ('owner', 'admin', 'hr_admin');
