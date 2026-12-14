import { GetObjectCommand } from '@aws-sdk/client-s3';
import { Injectable } from '@nestjs/common';
import {
  maskContactDetails,
  redactPii,
  findContactDetails,
  wrapUntrusted,
} from '@hrm/business-rules';
import type {
  AiSuggestion,
  CandidateMatchInsight,
  GoalIdea,
  JobDescriptionDraft,
  ReceiptSuggestion,
  ReplyDraft,
  ResumeParseSuggestion,
  SurveyThemes,
  TicketTriageSuggestion,
  WritingCheck,
} from '@hrm/shared-types';
import type {
  goalIdeasSchema,
  jobDraftSchema,
  ticketTriageSchema,
  writingCheckSchema,
} from '@hrm/validation';
import type { z } from 'zod';
import { AppException } from '../../common/http/app.exception.js';
import { PrismaService } from '../../infrastructure/database/prisma.service.js';
import { StorageService } from '../../infrastructure/storage/storage.service.js';
import type { AuthPrincipal } from '../access/principal.js';
import { AiPlatformService } from '../assistant/ai-platform.service.js';
import { KnowledgeService } from '../assistant/knowledge.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { UploadedFileLike } from '../employees/employee-documents.service.js';
import { EmployeesService } from '../employees/employees.service.js';
import { HelpdeskService } from '../helpdesk/helpdesk.service.js';
import { AiTaskService, MAX_DOCUMENT_CHARS, pdfText } from './ai-task.service.js';
import { TASKS } from './tasks.js';

type In<S extends z.ZodType> = z.output<S>;

const lines = (...parts: (string | null | undefined | false)[]) =>
  parts.filter((p): p is string => !!p).join('\n');

/**
 * AI help inside the modules (Phase 12b, ADR-021). Every method checks access to the record
 * through the owning module (or the same rules), sends only what the task needs, and returns a
 * suggestion: nothing here writes business data.
 */
@Injectable()
export class AiFeaturesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly tasks: AiTaskService,
    private readonly platform: AiPlatformService,
    private readonly knowledge: KnowledgeService,
    private readonly employees: EmployeesService,
    private readonly helpdesk: HelpdeskService,
  ) {}

  private async masked(text: string): Promise<string> {
    const s = await this.platform.settings();
    return s.redactPii ? redactPii(text).text : text;
  }

  // ---------------------------------------------------------------------------- recruitment

  /**
   * Résumé → candidate fields. E-mail and phone are found locally and masked before sending.
   * Either an uploaded file or the candidate's stored résumé.
   */
  async parseResume(
    principal: AuthPrincipal,
    source: { file?: UploadedFileLike; candidateId?: string },
  ): Promise<AiSuggestion<ResumeParseSuggestion>> {
    await this.tasks.ensureAvailable(principal, TASKS.resumeParse);
    let file = source.file;
    if (!file && source.candidateId) {
      const id = source.candidateId;
      file = await this.storedResume(id);
      await this.prisma.withTenant((tx) =>
        this.audit.record(tx, {
          action: 'candidate.resume_ai_parsed',
          entityType: 'candidate',
          entityId: id,
        }),
      );
    }
    let contact = { email: null as string | null, phone: null as string | null };
    const content = await this.tasks.documentContent(
      file,
      (text) => {
        contact = findContactDetails(text);
        return maskContactDetails(text);
      },
      'résumé',
    );
    const r = await this.tasks.run(principal, TASKS.resumeParse, content);
    return { ...r, suggestion: { ...r.suggestion, ...contact } };
  }

  private async storedResume(candidateId: string): Promise<UploadedFileLike> {
    const c = await this.prisma.withTenant((tx) =>
      tx.candidate.findFirst({
        where: { id: candidateId },
        select: { resumeStorageKey: true, resumeFileName: true },
      }),
    );
    if (!c) throw AppException.notFound('Candidate');
    if (!c.resumeStorageKey) throw AppException.notFound('Resume');
    const obj = await this.storage.client.send(
      new GetObjectCommand({ Bucket: this.storage.bucket, Key: c.resumeStorageKey }),
    );
    if (!obj.Body) throw AppException.notFound('Resume');
    const buffer = Buffer.from(await obj.Body.transformToByteArray());
    return { buffer, originalname: c.resumeFileName ?? 'resume', size: buffer.length };
  }

  /** Evidence-based comparison of an application with its opening. No score, no verdict. */
  async matchApplication(
    principal: AuthPrincipal,
    applicationId: string,
  ): Promise<AiSuggestion<CandidateMatchInsight>> {
    await this.tasks.ensureAvailable(principal, TASKS.match);
    const a = await this.prisma.withTenant((tx) =>
      tx.jobApplication.findFirst({
        where: { id: applicationId },
        select: {
          opening: {
            select: {
              title: true,
              description: true,
              requirements: true,
              experienceMinYears: true,
              experienceMaxYears: true,
            },
          },
          candidate: {
            select: {
              currentTitle: true,
              currentCompany: true,
              totalExperienceMonths: true,
              skills: true,
              resumeStorageKey: true,
            },
          },
        },
      }),
    );
    if (!a) throw AppException.notFound('Application');
    let resume = '';
    if (a.candidate.resumeStorageKey) {
      const id = await this.prisma.withTenant(async (tx) => {
        const row = await tx.jobApplication.findFirstOrThrow({
          where: { id: applicationId },
          select: { candidateId: true },
        });
        return row.candidateId;
      });
      const file = await this.storedResume(id);
      resume = (await pdfText(file.buffer)).slice(0, MAX_DOCUMENT_CHARS);
    }
    const o = a.opening;
    const c = a.candidate;
    const range =
      o.experienceMinYears !== null || o.experienceMaxYears !== null
        ? `Experience: ${String(o.experienceMinYears ?? 0)}–${o.experienceMaxYears === null ? 'any' : String(o.experienceMaxYears)} years`
        : null;
    const opening = lines(
      `Title: ${o.title}`,
      range,
      `Description:\n${o.description}`,
      o.requirements && `Requirements:\n${o.requirements}`,
    );
    const profile = lines(
      c.currentTitle && `Current title: ${c.currentTitle}`,
      c.currentCompany && `Current company: ${c.currentCompany}`,
      c.totalExperienceMonths !== null && `Experience: ${String(c.totalExperienceMonths)} months`,
      c.skills.length > 0 && `Skills: ${c.skills.join(', ')}`,
      resume ? `Résumé:\n${resume}` : 'No résumé text is available (only the profile above).',
    );
    return this.tasks.run(principal, TASKS.match, [
      { type: 'text', text: wrapUntrusted('job opening', opening) },
      { type: 'text', text: wrapUntrusted('candidate', maskContactDetails(profile)) },
    ]);
  }

  async draftJob(
    principal: AuthPrincipal,
    input: In<typeof jobDraftSchema>,
  ): Promise<AiSuggestion<JobDescriptionDraft>> {
    await this.tasks.ensureAvailable(principal, TASKS.jobDraft);
    const dept = input.departmentId
      ? await this.prisma.withTenant((tx) =>
          tx.department.findFirst({ where: { id: input.departmentId }, select: { name: true } }),
        )
      : null;
    const brief = lines(
      `Job title: ${input.title}`,
      dept && `Department: ${dept.name}`,
      input.employmentType &&
        `Employment type: ${input.employmentType.replace('_', ' ').toLowerCase()}`,
      input.experienceMinYears !== undefined &&
        `Experience from: ${String(input.experienceMinYears)} years`,
      input.experienceMaxYears !== undefined &&
        `Experience up to: ${String(input.experienceMaxYears)} years`,
      input.notes && `Notes from the hiring team:\n${await this.masked(input.notes)}`,
    );
    return this.tasks.run(principal, TASKS.jobDraft, [
      { type: 'text', text: wrapUntrusted('brief', brief) },
    ]);
  }

  // ---------------------------------------------------------------------------- expenses

  /** Reads a receipt image or PDF; the category is mapped to one of the organization's own. */
  async readReceipt(
    principal: AuthPrincipal,
    file: UploadedFileLike | undefined,
  ): Promise<AiSuggestion<ReceiptSuggestion>> {
    await this.tasks.ensureAvailable(principal, TASKS.receiptRead);
    const categories = await this.prisma.withTenant((tx) =>
      tx.expenseCategory.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true, code: true, name: true },
        orderBy: { name: 'asc' },
      }),
    );
    const doc = await this.tasks.documentContent(file, (t) => t, 'receipt');
    const r = await this.tasks.run(principal, TASKS.receiptRead, [
      {
        type: 'text',
        text: `Expense categories (code: name):\n${categories.map((c) => `${c.code}: ${c.name}`).join('\n') || '(none)'}`,
      },
      ...doc,
    ]);
    const s = r.suggestion;
    const category = categories.find((c) => c.code === s.categoryCode?.toUpperCase());
    return {
      ...r,
      suggestion: {
        merchant: s.merchant,
        date: s.date,
        currency: s.currency,
        amount: s.amount,
        description: s.description,
        categoryId: category?.id ?? null,
        notes: s.notes,
      },
    };
  }

  // ---------------------------------------------------------------------------- helpdesk

  /** Suggests a category (never a confidential one) and a priority for a new ticket. */
  async triageTicket(
    principal: AuthPrincipal,
    input: In<typeof ticketTriageSchema>,
  ): Promise<AiSuggestion<TicketTriageSuggestion>> {
    await this.tasks.ensureAvailable(principal, TASKS.triage);
    const categories = (await this.helpdesk.categories()).filter(
      (c) => c.status === 'ACTIVE' && !c.confidential,
    );
    const r = await this.tasks.run(principal, TASKS.triage, [
      {
        type: 'text',
        text: `Categories (code: name — description):\n${categories.map((c) => `${c.code}: ${c.name}${c.description ? ` — ${c.description}` : ''}`).join('\n') || '(none)'}`,
      },
      {
        type: 'text',
        text: wrapUntrusted(
          'ticket',
          await this.masked(`Subject: ${input.subject}\n\n${input.description}`),
        ),
      },
    ]);
    const category = categories.find((c) => c.code === r.suggestion.categoryCode?.toUpperCase());
    return {
      ...r,
      suggestion: {
        categoryId: category?.id ?? null,
        priority: r.suggestion.priority,
        reason: r.suggestion.reason,
      },
    };
  }

  /** A reply draft for an agent, grounded in the help articles and documents the agent may read. */
  async draftReply(principal: AuthPrincipal, ticketId: string): Promise<AiSuggestion<ReplyDraft>> {
    await this.tasks.ensureAvailable(principal, TASKS.replyDraft);
    const t = await this.helpdesk.get(principal, ticketId);
    if (!t.can.work)
      throw AppException.forbidden('Only agents working this ticket can draft replies');
    const thread = lines(
      `Subject: ${t.subject}`,
      `Description:\n${t.description}`,
      ...t.comments
        .filter((c) => !c.internal)
        .map((c) => `${c.byRequester ? 'Employee' : 'Agent'}: ${c.body}`),
    );
    const found = await this.knowledge.retrieve(principal, `${t.subject}\n${t.description}`, 5);
    const refs = new Map<string, (typeof found)[number]>();
    for (const c of found) {
      if (![...refs.values()].some((v) => v.sourceId === c.sourceId))
        refs.set(`S${String(refs.size + 1)}`, c);
    }
    const articles = [...refs.entries()]
      .map(([ref, c]) =>
        wrapUntrusted(
          `${ref}: ${c.title}`,
          found
            .filter((x) => x.sourceId === c.sourceId)
            .map((x) => x.content)
            .join('\n…\n'),
        ),
      )
      .join('\n\n');
    const r = await this.tasks.run(principal, TASKS.replyDraft, [
      {
        type: 'text',
        text: articles ? `Company articles:\n${articles}` : 'No company articles match.',
      },
      { type: 'text', text: wrapUntrusted('ticket', await this.masked(thread)) },
    ]);
    const sources = [...new Set(r.suggestion.sourceRefs)].flatMap((ref) => {
      const c = refs.get(ref);
      return c ? [{ ref, sourceType: c.sourceType, sourceId: c.sourceId, title: c.title }] : [];
    });
    return { ...r, suggestion: { reply: r.suggestion.reply, sources } };
  }

  // ---------------------------------------------------------------------------- performance

  async checkWriting(
    principal: AuthPrincipal,
    input: In<typeof writingCheckSchema>,
  ): Promise<AiSuggestion<WritingCheck>> {
    await this.tasks.ensureAvailable(principal, TASKS.writingCheck);
    return this.tasks.run(principal, TASKS.writingCheck, [
      { type: 'text', text: wrapUntrusted('draft feedback', await this.masked(input.text)) },
    ]);
  }

  async goalIdeas(
    principal: AuthPrincipal,
    input: In<typeof goalIdeasSchema>,
  ): Promise<AiSuggestion<{ ideas: GoalIdea[] }>> {
    await this.tasks.ensureAvailable(principal, TASKS.goalIdeas);
    const me = await this.employees.get(principal, await this.employees.selfId(principal));
    const role = lines(
      me.job?.designation && `Job title: ${me.job.designation.name}`,
      me.job?.department && `Department: ${me.job.department.name}`,
      input.notes && `Notes from the employee:\n${await this.masked(input.notes)}`,
    );
    return this.tasks.run(principal, TASKS.goalIdeas, [
      { type: 'text', text: wrapUntrusted('employee context', role || 'No role details.') },
    ]);
  }

  // ---------------------------------------------------------------------------- engagement

  /**
   * Themes from the free-text answers of a closed survey with enough responses. Only the answer
   * text is sent — no respondent, department or time — in a shuffled order.
   */
  async surveyThemes(
    principal: AuthPrincipal,
    surveyId: string,
  ): Promise<AiSuggestion<SurveyThemes>> {
    await this.tasks.ensureAvailable(principal, TASKS.surveyThemes);
    const { survey, answers, responses } = await this.prisma.withTenant(async (tx) => {
      const s = await tx.survey.findFirst({
        where: { id: surveyId },
        select: { status: true, minimumGroupSize: true, questions: true },
      });
      if (!s) throw AppException.notFound('Survey');
      const rows = await tx.surveyResponse.findMany({
        where: { surveyId },
        select: { answers: true },
      });
      const textIds = (s.questions as { id: string; type: string }[])
        .filter((q) => q.type === 'TEXT')
        .map((q) => q.id);
      const texts = rows.flatMap((r) =>
        textIds
          .map((id) => (r.answers as Record<string, unknown>)[id])
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .map((v) => v.trim().slice(0, 2000)),
      );
      return { survey: s, answers: texts, responses: rows.length };
    });
    if (survey.status !== 'CLOSED')
      throw AppException.conflict('Themes are available once the survey is closed');
    if (responses < survey.minimumGroupSize)
      throw AppException.conflict(
        `Themes need at least ${String(survey.minimumGroupSize)} responses to protect anonymity`,
      );
    if (!answers.length) throw AppException.conflict('This survey has no written answers');
    const shuffled = answers
      .map((a) => ({ a, k: Math.random() }))
      .sort((x, y) => x.k - y.k)
      .map(({ a }) => a);
    let budget = MAX_DOCUMENT_CHARS;
    const kept = shuffled.filter((a) => (budget -= a.length + 3) > 0);
    const r = await this.tasks.run(principal, TASKS.surveyThemes, [
      {
        type: 'text',
        text: wrapUntrusted(
          'survey answers',
          await this.masked(kept.map((a) => `- ${a.replace(/\n+/g, ' ')}`).join('\n')),
        ),
      },
    ]);
    return { ...r, suggestion: { responsesAnalysed: kept.length, themes: r.suggestion.themes } };
  }
}
