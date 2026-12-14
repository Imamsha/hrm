import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AppException } from '../../common/http/app.exception.js';
import type { PrismaService } from '../../infrastructure/database/prisma.service.js';
import type { AuthPrincipal } from '../access/principal.js';
import type { AiExtractRequest, AiExtractResult, AiProvider } from '../ai/ai-provider.js';
import { AI_TASK_LABELS, type AiPlatformService } from '../assistant/ai-platform.service.js';
import { AiTaskService } from './ai-task.service.js';
import { failedChecks, parseEvalFile } from './evals.js';
import { modelSchemaProblems, toModelSchema } from './model-schema.js';
import { TASKS } from './tasks.js';

const EVALS = fileURLToPath(new URL('../../../evals/', import.meta.url));

describe('AI task contracts', () => {
  const tasks = Object.values(TASKS);

  it('registers every task id with a usage label', () => {
    expect(tasks.map((t) => t.id).sort()).toEqual(Object.keys(AI_TASK_LABELS).sort());
    expect(new Set(tasks.map((t) => t.promptVersion)).size).toBe(tasks.length);
  });

  it.each(tasks.map((t) => [t.id, t] as const))(
    '%s sends a schema structured outputs accept',
    (_id, task) => {
      expect(modelSchemaProblems(toModelSchema(task.output))).toEqual([]);
    },
  );

  it.each(tasks.map((t) => [t.id, t] as const))(
    '%s has well-formed evaluation cases',
    (id, task) => {
      const cases = parseEvalFile(readFileSync(`${EVALS}${id}.jsonl`, 'utf8'));
      expect(cases.length).toBeGreaterThanOrEqual(3);
      expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
      const fields = Object.keys((task.output as unknown as z.ZodObject).shape);
      for (const c of cases) for (const check of c.expect) expect(fields).toContain(check.path);
    },
  );

  it('has no evaluation file without a task', () => {
    const ids = new Set<string>(tasks.map((t) => t.id));
    const orphans = readdirSync(EVALS).filter(
      (f) => f.endsWith('.jsonl') && !ids.has(f.slice(0, -6)),
    );
    expect(orphans).toEqual([]);
  });

  it('closes objects and makes every property required (nullable instead of optional)', () => {
    const s = toModelSchema(z.object({ a: z.string().max(3).optional(), b: z.number().min(1) }));
    expect(s).toMatchObject({ additionalProperties: false, required: ['a', 'b'] });
    expect(JSON.stringify(s)).not.toMatch(/maxLength|minimum/);
  });
});

describe('evaluation checks', () => {
  const out = { name: 'Priya', skills: ['TypeScript', 'SQL'], date: null, n: 3 };

  it('passes matching checks', () => {
    expect(
      failedChecks(out, [
        { path: 'name', equals: 'Priya' },
        { path: 'skills', includes: 'typescript' },
        { path: 'skills', excludes: 'java' },
        { path: 'date', isNull: true },
        { path: 'n', oneOf: [2, 3] },
        { path: 'skills', minItems: 2, maxItems: 2 },
      ]),
    ).toEqual([]);
  });

  it('reports failures with the value seen', () => {
    const f = failedChecks(out, [
      { path: 'name', equals: 'Ravi' },
      { path: 'skills', excludes: 'sql' },
      { path: 'date', isNull: false },
      { path: 'skills', maxItems: 1 },
    ]);
    expect(f).toHaveLength(4);
    expect(f[0]).toContain('"Priya"');
  });

  it('rejects malformed case files', () => {
    expect(() => parseEvalFile('{"id":"x"}')).toThrow(/line 1/);
    expect(() => parseEvalFile('{"id":"x","input":"y","expect":[{"path":"a","bogus":1}]}')).toThrow(
      /unknown check/,
    );
  });
});

// ------------------------------------------------------------------------------ task runner

const principal = { userId: 'u1', organizationId: 'o1' } as AuthPrincipal;

function harness(answer: (r: AiExtractRequest) => Promise<AiExtractResult>, readsPdf = false) {
  const recorded: { outcome: string; feature: string }[] = [];
  const extract = vi.fn(answer);
  const provider = {
    id: 'stub',
    model: 'stub-model',
    enabled: true,
    readsPdf,
    extract,
  } as unknown as AiProvider;
  const platform = {
    provider,
    assertCanCall: vi.fn(() => Promise.resolve()),
    record: vi.fn((_tx: unknown, row: { outcome: string; feature: string }) => {
      recorded.push(row);
      return Promise.resolve();
    }),
  } as unknown as AiPlatformService;
  const prisma = {
    withTenant: (fn: (tx: unknown) => unknown) => Promise.resolve(fn({})),
  } as unknown as PrismaService;
  return { service: new AiTaskService(prisma, platform), extract, recorded };
}

const result = (stop: AiExtractResult['stop'], output: unknown): AiExtractResult => ({
  stop,
  output,
  model: 'stub-model',
  usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
  latencyMs: 3,
});

const triage = { categoryCode: 'IT', priority: 'LOW', reason: 'A question.' };

describe('AiTaskService.run', () => {
  it('returns a validated suggestion and meters it under the task id', async () => {
    const h = harness(() => Promise.resolve(result('END', triage)));
    const r = await h.service.run(principal, TASKS.triage, [{ type: 'text', text: 'x' }]);
    expect(r).toEqual({ suggestion: triage, model: 'stub-model', promptVersion: 'triage.v1' });
    expect(h.recorded).toEqual([
      expect.objectContaining({ feature: 'helpdesk.triage', outcome: 'OK' }),
    ]);
    const req = h.extract.mock.calls[0]?.[0];
    expect(req?.schemaName).toBe('helpdesk_triage');
    expect(req?.schema).toMatchObject({ type: 'object', additionalProperties: false });
  });

  it('rejects output outside the full schema (503) and records an error', async () => {
    const h = harness(() => Promise.resolve(result('END', { ...triage, priority: 'NOW' })));
    await expect(h.service.run(principal, TASKS.triage, [])).rejects.toMatchObject({
      status: 503,
    });
    expect(h.recorded[0]?.outcome).toBe('ERROR');
  });

  it('records refusals and never uses their output', async () => {
    const h = harness(() => Promise.resolve(result('REFUSED', null)));
    await expect(h.service.run(principal, TASKS.triage, [])).rejects.toBeInstanceOf(AppException);
    expect(h.recorded[0]?.outcome).toBe('REFUSED');
  });

  it('treats a cut-off answer and a provider failure as unusable', async () => {
    const cut = harness(() => Promise.resolve(result('MAX_TOKENS', null)));
    await expect(cut.service.run(principal, TASKS.triage, [])).rejects.toMatchObject({
      status: 503,
    });
    const down = harness(() => Promise.reject(new Error('socket hang up')));
    await expect(down.service.run(principal, TASKS.triage, [])).rejects.toMatchObject({
      status: 503,
    });
    expect(down.recorded[0]?.outcome).toBe('ERROR');
  });
});

async function textPdf(text: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  page.drawText(text, {
    x: 40,
    y: 700,
    size: 11,
    font: await doc.embedFont(StandardFonts.Helvetica),
  });
  return Buffer.from(await doc.save());
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('AiTaskService.documentContent', () => {
  const file = (buffer: Buffer) => ({ buffer, size: buffer.length });

  it('sends the text layer of a PDF, masked and wrapped as untrusted data', async () => {
    const h = harness(() => Promise.resolve(result('END', null)));
    const pdf = await textPdf('Priya Raman priya@example.com Senior Engineer at Acme Payments');
    const parts = await h.service.documentContent(
      file(pdf),
      (t) => t.replace('priya@example.com', '[EMAIL]'),
      'résumé',
    );
    expect(parts).toHaveLength(1);
    const part = parts[0];
    expect(part?.type).toBe('text');
    if (part?.type === 'text') {
      expect(part.text).toContain('[EMAIL]');
      expect(part.text).not.toContain('priya@example.com');
      expect(part.text).toContain('untrusted_data');
    }
  });

  it('sends images as they are', async () => {
    const h = harness(() => Promise.resolve(result('END', null)));
    const parts = await h.service.documentContent(file(PNG), (t) => t, 'receipt');
    expect(parts).toEqual([{ type: 'image', mediaType: 'image/png', data: PNG }]);
  });

  it('needs a provider that reads PDFs for scans', async () => {
    const blank = Buffer.from(await (await PDFDocument.create()).addPage().doc.save());
    const without = harness(() => Promise.resolve(result('END', null)), false);
    await expect(without.service.documentContent(file(blank), (t) => t, 'r')).rejects.toMatchObject(
      {
        status: 400,
      },
    );
    const reader = harness(() => Promise.resolve(result('END', null)), true);
    const parts = await reader.service.documentContent(file(blank), (t) => t, 'r');
    expect(parts[0]?.type).toBe('pdf');
  });

  it('rejects missing, oversized and unknown files', async () => {
    const h = harness(() => Promise.resolve(result('END', null)));
    await expect(h.service.documentContent(undefined, (t) => t, 'r')).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      h.service.documentContent({ buffer: PNG, size: 11 * 1024 * 1024 }, (t) => t, 'r'),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      h.service.documentContent(file(Buffer.from('hello world')), (t) => t, 'r'),
    ).rejects.toMatchObject({ status: 400 });
  });
});
