import { Injectable, Logger } from '@nestjs/common';
import { wrapUntrusted } from '@hrm/business-rules';
import type { AiSuggestion } from '@hrm/shared-types';
import { extractText, getDocumentProxy } from 'unpdf';
import type { z } from 'zod';
import { AppException } from '../../common/http/app.exception.js';
import { PrismaService } from '../../infrastructure/database/prisma.service.js';
import type { AuthPrincipal } from '../access/principal.js';
import type { AiContentPart, AiExtractResult } from '../ai/ai-provider.js';
import { AiPlatformService, type AiOutcomeValue } from '../assistant/ai-platform.service.js';
import { sniffContentType } from '../employees/employee-documents.service.js';
import { toModelSchema } from './model-schema.js';
import type { AiTask } from './tasks.js';

/** Characters of document text sent at most (about 25k tokens). */
export const MAX_DOCUMENT_CHARS = 100_000;
/** Below this many characters a PDF is treated as scanned (no usable text layer). */
const MIN_TEXT_CHARS = 40;

export const UNUSABLE =
  'The AI suggestion could not be used. Try again, or fill in the fields yourself.';

/**
 * Runs AI tasks (ADR-021): checks the organization's opt-in and limits, calls the provider with
 * structured output, re-validates the answer with the task's full schema and meters the call.
 * Nothing is stored apart from the usage row.
 */
@Injectable()
export class AiTaskService {
  private readonly logger = new Logger(AiTaskService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly platform: AiPlatformService,
  ) {}

  /** Throws early (before any document work) when the caller cannot use AI right now. */
  ensureAvailable(principal: AuthPrincipal, task: AiTask): Promise<unknown> {
    return this.platform.assertCanCall(principal, task.id);
  }

  async run<S extends z.ZodType>(
    principal: AuthPrincipal,
    task: AiTask<S>,
    content: AiContentPart[],
  ): Promise<AiSuggestion<z.output<S>>> {
    await this.platform.assertCanCall(principal, task.id);
    const started = performance.now();
    let result: AiExtractResult | null = null;
    let failure: unknown = null;
    try {
      result = await this.platform.provider.extract({
        system: task.system,
        content,
        schema: toModelSchema(task.output),
        schemaName: task.id.replace(/[^a-zA-Z0-9_-]/g, '_'),
        effort: task.effort,
        maxOutputTokens: task.maxOutputTokens,
      });
    } catch (err) {
      if (err instanceof AppException) throw err;
      failure = err;
      this.logger.warn(`AI task ${task.id} failed: ${(err as Error).message}`);
    }
    const parsed = result?.stop === 'END' ? task.output.safeParse(result.output) : null;
    const outcome: AiOutcomeValue =
      result?.stop === 'REFUSED' ? 'REFUSED' : parsed?.success ? 'OK' : 'ERROR';
    if (result && result.stop === 'END' && !parsed?.success)
      this.logger.warn(`AI task ${task.id} returned output outside its schema`);
    await this.prisma.withTenant((tx) =>
      this.platform.record(tx, {
        organizationId: principal.organizationId ?? '',
        userId: principal.userId,
        feature: task.id,
        provider: this.platform.provider.id,
        model: result?.model ?? this.platform.provider.model ?? '',
        promptVersion: task.promptVersion,
        usage: result?.usage,
        latencyMs: result?.latencyMs ?? performance.now() - started,
        outcome,
      }),
    );
    if (outcome === 'REFUSED')
      throw AppException.serviceUnavailable(
        'The AI provider declined this request. Fill in the fields yourself.',
      );
    if (!parsed?.success || !result) {
      throw AppException.serviceUnavailable(
        failure ? 'The AI service did not respond. Try again later.' : UNUSABLE,
      );
    }
    return { suggestion: parsed.data, model: result.model, promptVersion: task.promptVersion };
  }

  /**
   * Turns an uploaded document into content for the provider. PDFs with a text layer are sent as
   * (optionally masked) text, which is cheaper and works with every provider; scanned PDFs need a
   * provider that reads PDFs; images go to the vision model as they are.
   */
  async documentContent(
    file: { buffer: Buffer; size: number } | undefined,
    mask: (text: string) => string,
    label: string,
  ): Promise<AiContentPart[]> {
    if (!file || file.size === 0) throw AppException.badRequest('Attach a file', 'file');
    if (file.size > 10 * 1024 * 1024)
      throw AppException.badRequest('Files can be at most 10 MB', 'file');
    const type = sniffContentType(file.buffer);
    if (!type) throw AppException.badRequest('Upload a PDF, PNG, JPEG or WebP file', 'file');
    if (type === 'application/pdf') {
      const text = await pdfText(file.buffer);
      if (text.length >= MIN_TEXT_CHARS)
        return [
          { type: 'text', text: wrapUntrusted(label, mask(text.slice(0, MAX_DOCUMENT_CHARS))) },
        ];
      if (!this.platform.provider.readsPdf)
        throw AppException.badRequest(
          'This PDF has no text layer and the configured AI provider cannot read scans. Upload a photo (PNG or JPEG) instead.',
          'file',
        );
      return [{ type: 'pdf', data: file.buffer }];
    }
    return [{ type: 'image', mediaType: type, data: file.buffer }];
  }
}

/** Text layer of a PDF ('' when there is none or it cannot be read). */
export async function pdfText(data: Buffer): Promise<string> {
  try {
    const pdf = await getDocumentProxy(new Uint8Array(data));
    const { text } = await extractText(pdf, { mergePages: true });
    return text.replace(/[ \t]+/g, ' ').trim();
  } catch {
    return '';
  }
}
