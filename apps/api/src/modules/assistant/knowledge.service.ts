import { GetObjectCommand } from '@aws-sdk/client-s3';
import { Injectable, Logger } from '@nestjs/common';
import { chunkText, reciprocalRankFusion } from '@hrm/business-rules';
import type { KnowledgeSourceItem, KnowledgeSourceType } from '@hrm/shared-types';
import { extractText } from 'unpdf';
import { uuidv7 } from '../../common/ids.js';
import {
  PrismaService,
  type TenantTransaction,
} from '../../infrastructure/database/prisma.service.js';
import { StorageService } from '../../infrastructure/storage/storage.service.js';
import type { AuthPrincipal } from '../access/principal.js';
import { toPgVector } from '../ai/pgvector.js';
import { LibraryService } from '../documents/library.service.js';
import { AiPlatformService } from './ai-platform.service.js';

const EMBED_BATCH = 32;
const CANDIDATES = 20;

export interface RetrievedChunk {
  chunkId: string;
  sourceType: KnowledgeSourceType;
  sourceId: string;
  title: string;
  content: string;
}

interface CurrentSource {
  type: KnowledgeSourceType;
  id: string;
  title: string;
  fingerprint: string;
  load: () => Promise<string>;
}

/** Words of a question as an OR full-text query (stop words are dropped by the dictionary). */
export function orTsQuery(question: string): string | null {
  const words = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 24);
  return words.length ? words.join(' | ') : null;
}

/**
 * Knowledge index for retrieval-augmented answers (ADR-020): published library documents and
 * knowledge-base articles, chunked, searchable by full text and (when configured) by embeddings.
 */
@Injectable()
export class KnowledgeService {
  private readonly logger = new Logger(KnowledgeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly library: LibraryService,
    private readonly platform: AiPlatformService,
  ) {}

  // ---------------------------------------------------------------------------- index

  /** Ids of tenants that turned AI on (indexing sweep). */
  async tenantsWithAi(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT app.tenants_with_ai_enabled() AS id`;
    return rows.map((r) => r.id);
  }

  private async pdfText(storageKey: string): Promise<string> {
    const obj = await this.storage.client.send(
      new GetObjectCommand({ Bucket: this.storage.bucket, Key: storageKey }),
    );
    if (!obj.Body) return '';
    const bytes = await obj.Body.transformToByteArray();
    const { text } = await extractText(bytes);
    return text.join('\n\n');
  }

  private async currentSources(tx: TenantTransaction): Promise<CurrentSource[]> {
    const docs = await tx.libraryDocument.findMany({
      where: { status: 'PUBLISHED' },
      select: {
        id: true,
        title: true,
        currentVersion: true,
        versions: { select: { version: true, storageKey: true } },
      },
    });
    const articles = await tx.kbArticle.findMany({
      where: { status: 'PUBLISHED' },
      select: { id: true, title: true, body: true, updatedAt: true },
    });
    return [
      ...docs.flatMap((d): CurrentSource[] => {
        const v = d.versions.find((x) => x.version === d.currentVersion);
        return v
          ? [
              {
                type: 'LIBRARY_DOCUMENT',
                id: d.id,
                title: d.title,
                fingerprint: `v${String(d.currentVersion)}`,
                load: () => this.pdfText(v.storageKey),
              },
            ]
          : [];
      }),
      ...articles.map((a): CurrentSource => ({
        type: 'KB_ARTICLE',
        id: a.id,
        title: a.title,
        fingerprint: a.updatedAt.toISOString(),
        load: () => Promise.resolve(a.body),
      })),
    ];
  }

  /**
   * Brings the tenant's index up to date: removes sources that are no longer published and
   * (re)builds sources whose content or embedding model changed. Runs in a tenant job context.
   */
  async indexTenant(organizationId: string): Promise<{ indexed: number; removed: number }> {
    const embedModel = this.platform.embeddings.enabled ? this.platform.embeddings.model : null;
    const { current, existing } = await this.prisma.withTenant(async (tx) => ({
      current: await this.currentSources(tx),
      existing: await tx.knowledgeSource.findMany({
        select: {
          id: true,
          sourceType: true,
          sourceId: true,
          fingerprint: true,
          embeddingModel: true,
          status: true,
        },
      }),
    }));
    const key = (t: string, id: string) => `${t}:${id}`;
    const currentKeys = new Set(current.map((c) => key(c.type, c.id)));
    const stale = existing.filter((e) => !currentKeys.has(key(e.sourceType, e.sourceId)));
    if (stale.length)
      await this.prisma.withTenant((tx) =>
        tx.knowledgeSource.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } }),
      );

    const byKey = new Map(existing.map((e) => [key(e.sourceType, e.sourceId), e]));
    let indexed = 0;
    for (const src of current) {
      const prev = byKey.get(key(src.type, src.id));
      const upToDate =
        prev &&
        prev.fingerprint === src.fingerprint &&
        (prev.status !== 'INDEXED' || prev.embeddingModel === embedModel);
      if (upToDate) continue;
      await this.indexSource(organizationId, src, embedModel);
      indexed++;
    }
    return { indexed, removed: stale.length };
  }

  private async indexSource(
    organizationId: string,
    src: CurrentSource,
    embedModel: string | null,
  ): Promise<void> {
    let status: 'INDEXED' | 'NO_TEXT' | 'FAILED' = 'INDEXED';
    let error: string | null = null;
    let chunks: string[] = [];
    let vectors: number[][] | null = null;
    try {
      const text = await src.load();
      chunks = chunkText(text).map((c) => `${src.title}\n${c}`);
      if (!chunks.length) status = 'NO_TEXT';
      else if (embedModel) {
        vectors = [];
        for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
          const res = await this.platform.embeddings.embed({
            inputs: chunks.slice(i, i + EMBED_BATCH),
          });
          vectors.push(...res.vectors);
          await this.prisma.withTenant((tx) =>
            this.platform.record(tx, {
              organizationId,
              userId: null,
              feature: 'knowledge-index',
              provider: 'openai-compatible',
              model: res.model,
              embeddingTokens: res.usage.totalTokens,
              latencyMs: res.latencyMs,
              outcome: 'OK',
            }),
          );
        }
      }
    } catch (err) {
      status = 'FAILED';
      error = 'The document could not be read or embedded';
      chunks = [];
      vectors = null;
      this.logger.warn(`Indexing ${src.type} ${src.id} failed: ${(err as Error).message}`);
    }

    await this.prisma.withTenant(async (tx) => {
      // A tenant job and the sweep may index the same source at once: serialise the rewrite so
      // the second run sees the first's chunks and replaces them instead of duplicating them.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`knowledge:${organizationId}:${src.type}:${src.id}`}, 0))`;
      const row = await tx.knowledgeSource.upsert({
        where: {
          organizationId_sourceType_sourceId: {
            organizationId,
            sourceType: src.type,
            sourceId: src.id,
          },
        },
        create: {
          organizationId,
          sourceType: src.type,
          sourceId: src.id,
          title: src.title.slice(0, 200),
          fingerprint: src.fingerprint,
          status,
          chunkCount: chunks.length,
          embeddingModel: vectors ? embedModel : null,
          error,
        },
        update: {
          title: src.title.slice(0, 200),
          fingerprint: src.fingerprint,
          status,
          chunkCount: chunks.length,
          embeddingModel: vectors ? embedModel : null,
          error,
          indexedAt: new Date(),
        },
        select: { id: true },
      });
      await tx.knowledgeChunk.deleteMany({ where: { knowledgeSourceId: row.id } });
      for (const [i, content] of chunks.entries()) {
        const v = vectors?.[i];
        if (v)
          await tx.$executeRaw`
            INSERT INTO knowledge_chunks (id, organization_id, knowledge_source_id, chunk_index, content, embedding, embedding_model)
            VALUES (${uuidv7()}::uuid, ${organizationId}::uuid, ${row.id}::uuid, ${i}, ${content}, ${toPgVector(v)}::vector, ${embedModel})`;
        else
          await tx.knowledgeChunk.create({
            data: {
              id: uuidv7(),
              organizationId,
              knowledgeSourceId: row.id,
              chunkIndex: i,
              content,
            },
          });
      }
    });
  }

  sources(): Promise<KnowledgeSourceItem[]> {
    return this.prisma.withTenant(async (tx) =>
      (
        await tx.knowledgeSource.findMany({ orderBy: [{ sourceType: 'asc' }, { title: 'asc' }] })
      ).map((s) => ({
        id: s.id,
        sourceType: s.sourceType,
        sourceId: s.sourceId,
        title: s.title,
        status: s.status,
        chunks: s.chunkCount,
        embedded: s.embeddingModel !== null,
        error: s.error,
        indexedAt: s.indexedAt.toISOString(),
      })),
    );
  }

  // ---------------------------------------------------------------------------- retrieval

  /** Knowledge sources the caller may read: their visible published documents and published articles. */
  private async allowedSourceIds(tx: TenantTransaction, docs: string[]): Promise<string[]> {
    const articles = (
      await tx.kbArticle.findMany({ where: { status: 'PUBLISHED' }, select: { id: true } })
    ).map((a) => a.id);
    const rows = await tx.knowledgeSource.findMany({
      where: {
        status: 'INDEXED',
        OR: [
          { sourceType: 'LIBRARY_DOCUMENT', sourceId: { in: docs } },
          { sourceType: 'KB_ARTICLE', sourceId: { in: articles } },
        ],
      },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /**
   * Hybrid retrieval limited, BEFORE ranking, to sources the caller may read. Full-text always;
   * vector similarity too when embeddings are configured. Merged by reciprocal rank fusion.
   */
  async retrieve(principal: AuthPrincipal, question: string, limit = 6): Promise<RetrievedChunk[]> {
    const embeddings = this.platform.embeddings;
    let queryVector: number[] | null = null;
    if (embeddings.enabled) {
      try {
        const res = await embeddings.embed({ inputs: [question] });
        queryVector = res.vectors[0] ?? null;
        await this.prisma.withTenant((tx) =>
          this.platform.record(tx, {
            organizationId: principal.organizationId ?? '',
            userId: principal.userId,
            feature: 'knowledge-search',
            provider: 'openai-compatible',
            model: res.model,
            embeddingTokens: res.usage.totalTokens,
            latencyMs: res.latencyMs,
            outcome: 'OK',
          }),
        );
      } catch (err) {
        // Keyword search still works without the embeddings endpoint.
        this.logger.warn(`Query embedding failed: ${(err as Error).message}`);
      }
    }
    // The library's own audience rules decide which documents this caller may read.
    const docs = (await this.library.list(principal))
      .filter((d) => d.status === 'PUBLISHED')
      .map((d) => d.id);
    return this.prisma.withTenant(async (tx) => {
      const allowed = await this.allowedSourceIds(tx, docs);
      if (!allowed.length) return [];
      const lists: string[][] = [];
      const ts = orTsQuery(question);
      if (ts) {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT c.id FROM knowledge_chunks c, to_tsquery('english', ${ts}) q
          WHERE c.knowledge_source_id = ANY(${allowed}::uuid[])
            AND to_tsvector('english'::regconfig, c.content) @@ q
          ORDER BY ts_rank(to_tsvector('english'::regconfig, c.content), q) DESC
          LIMIT ${CANDIDATES}`;
        lists.push(rows.map((r) => r.id));
      }
      if (queryVector && embeddings.model) {
        const rows = await tx.$queryRaw<{ id: string }[]>`
          SELECT c.id FROM knowledge_chunks c
          WHERE c.knowledge_source_id = ANY(${allowed}::uuid[])
            AND c.embedding_model = ${embeddings.model}
            AND vector_dims(c.embedding) = ${queryVector.length}
          ORDER BY c.embedding <=> ${toPgVector(queryVector)}::vector
          LIMIT ${CANDIDATES}`;
        lists.push(rows.map((r) => r.id));
      }
      const top = reciprocalRankFusion(lists).slice(0, limit);
      if (!top.length) return [];
      const chunks = await tx.knowledgeChunk.findMany({
        where: { id: { in: top } },
        select: {
          id: true,
          content: true,
          source: { select: { sourceType: true, sourceId: true, title: true } },
        },
      });
      const byId = new Map(chunks.map((c) => [c.id, c]));
      return top.flatMap((id) => {
        const c = byId.get(id);
        return c
          ? [
              {
                chunkId: c.id,
                sourceType: c.source.sourceType,
                sourceId: c.source.sourceId,
                title: c.source.title,
                content: c.content,
              },
            ]
          : [];
      });
    });
  }
}
