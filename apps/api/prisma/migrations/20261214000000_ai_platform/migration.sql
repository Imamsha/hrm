-- Phase 12a: AI platform and HR assistant (ADR-020).

-- CreateEnum
CREATE TYPE "ai_outcome" AS ENUM ('OK', 'REFUSED', 'ERROR', 'LIMITED');

-- CreateEnum
CREATE TYPE "ai_message_role" AS ENUM ('USER', 'ASSISTANT');

-- CreateEnum
CREATE TYPE "ai_tool_outcome" AS ENUM ('OK', 'DENIED', 'INVALID', 'ERROR');

-- CreateEnum
CREATE TYPE "knowledge_source_type" AS ENUM ('LIBRARY_DOCUMENT', 'KB_ARTICLE');

-- CreateEnum
CREATE TYPE "knowledge_source_status" AS ENUM ('INDEXED', 'NO_TEXT', 'FAILED');

-- CreateTable
CREATE TABLE "ai_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "daily_message_limit" INTEGER DEFAULT 50,
    "monthly_token_limit" BIGINT,
    "redact_pii" BOOLEAN NOT NULL DEFAULT true,
    "updated_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ai_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_conversations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "provider" VARCHAR(30) NOT NULL,
    "model" VARCHAR(100) NOT NULL,
    "prompt_version" VARCHAR(40) NOT NULL,
    "system_prompt" TEXT NOT NULL,
    "tool_names" VARCHAR(60)[],
    "message_count" INTEGER NOT NULL DEFAULT 0,
    "archived_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ai_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_messages" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "role" "ai_message_role" NOT NULL,
    "content" TEXT NOT NULL,
    "citations" JSONB NOT NULL DEFAULT '[]',
    "tools" JSONB NOT NULL DEFAULT '[]',
    "native" TEXT NOT NULL DEFAULT '[]',
    "status" "ai_outcome" NOT NULL DEFAULT 'OK',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_usage" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID,
    "feature" VARCHAR(40) NOT NULL,
    "provider" VARCHAR(30) NOT NULL,
    "model" VARCHAR(100) NOT NULL,
    "prompt_version" VARCHAR(40),
    "conversation_id" UUID,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_write_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_read_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost" DECIMAL(14,6),
    "currency" CHAR(3) NOT NULL,
    "latency_ms" INTEGER NOT NULL DEFAULT 0,
    "outcome" "ai_outcome" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_tool_calls" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "tool" VARCHAR(60) NOT NULL,
    "input" JSONB NOT NULL,
    "outcome" "ai_tool_outcome" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_tool_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_sources" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "source_type" "knowledge_source_type" NOT NULL,
    "source_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "fingerprint" VARCHAR(100) NOT NULL,
    "status" "knowledge_source_status" NOT NULL,
    "chunk_count" INTEGER NOT NULL DEFAULT 0,
    "embedding_model" VARCHAR(100),
    "error" VARCHAR(500),
    "indexed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_chunks" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "knowledge_source_id" UUID NOT NULL,
    "chunk_index" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "embedding" vector,
    "embedding_model" VARCHAR(100),

    CONSTRAINT "knowledge_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_settings_organization_id_key" ON "ai_settings"("organization_id");

-- CreateIndex
CREATE INDEX "ai_conversations_organization_id_user_id_updated_at_idx" ON "ai_conversations"("organization_id", "user_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "ai_conversations_organization_id_id_key" ON "ai_conversations"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_messages_conversation_id_seq_key" ON "ai_messages"("conversation_id", "seq");

-- CreateIndex
CREATE INDEX "ai_usage_organization_id_created_at_idx" ON "ai_usage"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "ai_usage_organization_id_user_id_created_at_idx" ON "ai_usage"("organization_id", "user_id", "created_at");

-- CreateIndex
CREATE INDEX "ai_tool_calls_organization_id_conversation_id_idx" ON "ai_tool_calls"("organization_id", "conversation_id");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_sources_organization_id_source_type_source_id_key" ON "knowledge_sources"("organization_id", "source_type", "source_id");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_sources_organization_id_id_key" ON "knowledge_sources"("organization_id", "id");

-- CreateIndex
CREATE INDEX "knowledge_chunks_organization_id_idx" ON "knowledge_chunks"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_chunks_knowledge_source_id_chunk_index_key" ON "knowledge_chunks"("knowledge_source_id", "chunk_index");

-- AddForeignKey
ALTER TABLE "ai_settings" ADD CONSTRAINT "ai_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_messages" ADD CONSTRAINT "ai_messages_organization_id_conversation_id_fkey" FOREIGN KEY ("organization_id", "conversation_id") REFERENCES "ai_conversations"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_tool_calls" ADD CONSTRAINT "ai_tool_calls_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_tool_calls" ADD CONSTRAINT "ai_tool_calls_organization_id_conversation_id_fkey" FOREIGN KEY ("organization_id", "conversation_id") REFERENCES "ai_conversations"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_sources" ADD CONSTRAINT "knowledge_sources_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_chunks" ADD CONSTRAINT "knowledge_chunks_organization_id_knowledge_source_id_fkey" FOREIGN KEY ("organization_id", "knowledge_source_id") REFERENCES "knowledge_sources"("organization_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------------------------
-- Integrity
-- ---------------------------------------------------------------------------------------------
ALTER TABLE "ai_settings"
  ADD CONSTRAINT "ai_settings_daily_limit_check" CHECK ("daily_message_limit" IS NULL OR "daily_message_limit" > 0),
  ADD CONSTRAINT "ai_settings_monthly_limit_check" CHECK ("monthly_token_limit" IS NULL OR "monthly_token_limit" > 0);
ALTER TABLE "ai_conversations"
  ADD CONSTRAINT "ai_conversations_count_check" CHECK ("message_count" >= 0);
ALTER TABLE "ai_messages"
  ADD CONSTRAINT "ai_messages_seq_check" CHECK ("seq" >= 1);
ALTER TABLE "ai_usage"
  ADD CONSTRAINT "ai_usage_tokens_check" CHECK (
    "input_tokens" >= 0 AND "output_tokens" >= 0 AND "cache_write_tokens" >= 0
    AND "cache_read_tokens" >= 0 AND "latency_ms" >= 0 AND ("cost" IS NULL OR "cost" >= 0)
  );
ALTER TABLE "knowledge_sources"
  ADD CONSTRAINT "knowledge_sources_count_check" CHECK ("chunk_count" >= 0);

-- Full-text search over chunks (retrieval uses exactly this expression).
CREATE INDEX "knowledge_chunks_fts_idx" ON "knowledge_chunks"
  USING gin (to_tsvector('english'::regconfig, "content"));

-- Logs and messages are append-only; updated_at is maintained by the database.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_messages', 'ai_usage', 'ai_tool_calls'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.prevent_mutation()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION app.prevent_mutation()', t || '_no_truncate', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['ai_settings', 'ai_conversations'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Indexing sweep: ids of tenants that turned AI on, and nothing else.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.tenants_with_ai_enabled()
  RETURNS SETOF uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT s.organization_id FROM public.ai_settings s WHERE s.enabled
$$;

-- ---------------------------------------------------------------------------------------------
-- Row-Level Security
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ai_settings', 'ai_conversations', 'ai_messages', 'ai_usage', 'ai_tool_calls',
    'knowledge_sources', 'knowledge_chunks'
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
    REVOKE UPDATE, DELETE, TRUNCATE ON "ai_messages", "ai_usage", "ai_tool_calls" FROM hrm_app;
    REVOKE DELETE, TRUNCATE ON "ai_settings", "ai_conversations" FROM hrm_app;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app TO hrm_app;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- Permissions (mirror @hrm/shared-types) and grants for EXISTING organizations' system roles.
-- ---------------------------------------------------------------------------------------------
INSERT INTO "permissions" ("key", "module", "description") VALUES
  ('ai.assistant.use',   'ai', 'Use the HR assistant'),
  ('ai.settings.manage', 'ai', 'Turn AI on or off, limits and the knowledge index'),
  ('ai.usage.read',      'ai', 'AI usage and cost (no conversation content)');

INSERT INTO "role_permissions" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", 'ai.assistant.use'
FROM "roles" r WHERE r."is_system" AND r."key" IN ('owner', 'admin', 'hr_admin', 'finance', 'manager', 'employee');

INSERT INTO "role_permissions" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", p.key
FROM "roles" r CROSS JOIN (VALUES ('ai.settings.manage'), ('ai.usage.read')) AS p(key)
WHERE r."is_system" AND r."key" IN ('owner', 'admin');

INSERT INTO "role_permissions" ("organization_id", "role_id", "permission_key")
SELECT r."organization_id", r."id", 'ai.usage.read'
FROM "roles" r WHERE r."is_system" AND r."key" = 'finance';
