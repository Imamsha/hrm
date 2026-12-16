import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  nextScheduleLocal,
  type ReportDefinition,
  ReportDefinitionError,
  type ReportPeriod,
  resolvePeriod,
  runReport,
  wrapUntrusted,
  zonedDate,
  zonedInstant,
} from '@hrm/business-rules';
import {
  type AiSuggestion,
  type AnalyticsSummary,
  PERMISSIONS,
  type Permission,
  type RegisterTitleBlock,
  type ReportChartDto,
  type ReportDatasetId,
  type ReportDatasetInfo,
  type ReportDefinitionDto,
  type ReportFormat,
  type ReportPeriodId,
  type ReportResultDto,
  type ReportRunItem,
  type ReportScheduleItem,
  type SavedReportItem,
} from '@hrm/shared-types';
import type {
  reportExportSchema,
  reportRunSchema,
  reportScheduleSchema,
  reportShareSchema,
  savedReportExportSchema,
  savedReportRunSchema,
  savedReportSchema,
} from '@hrm/validation';
import type { z } from 'zod';
import { Prisma } from '../../../generated/prisma/client.js';
import { uuidv7 } from '../../common/ids.js';
import { AppException } from '../../common/http/app.exception.js';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/env.schema.js';
import {
  PrismaService,
  type TenantTransaction,
} from '../../infrastructure/database/prisma.service.js';
import { StorageService } from '../../infrastructure/storage/storage.service.js';
import { AccessService } from '../access/access.service.js';
import { type AuthPrincipal, hasOrganizationWide } from '../access/principal.js';
import { AiTaskService } from '../ai-tasks/ai-task.service.js';
import { TASKS } from '../ai-tasks/tasks.js';
import { AuditService } from '../audit/audit.service.js';
import { MailService } from '../notifications/mail.service.js';
import { reportFailedEmail, reportReadyEmail } from '../notifications/mail.templates.js';
import { canUseDataset, DATASETS, datasetInfo } from './datasets.js';
import { type ExportMeta, exportFileName, renderExport } from './exporters.js';
import { type Executed, orgTimeZone, ReportRunner } from './report-runner.service.js';

type Out<S extends z.ZodType> = z.output<S>;

const P = PERMISSIONS;
/** Report files are kept for 30 days (ADR-022). */
export const REPORT_FILE_DAYS = 30;

const savedSelect = {
  id: true,
  kind: true,
  name: true,
  description: true,
  dataset: true,
  definition: true,
  chart: true,
  sourceReference: true,
  titleBlock: true,
  ownerMembershipId: true,
  createdAt: true,
  updatedAt: true,
  owner: { select: { id: true, user: { select: { fullName: true } } } },
  shares: { select: { role: { select: { id: true, name: true } } } },
  _count: { select: { schedules: { where: { archivedAt: null } } } },
} satisfies Prisma.SavedReportSelect;
type SavedRow = Prisma.SavedReportGetPayload<{ select: typeof savedSelect }>;

const scheduleSelect = {
  id: true,
  reportId: true,
  frequency: true,
  weekday: true,
  dayOfMonth: true,
  hour: true,
  period: true,
  format: true,
  active: true,
  nextRunAt: true,
  lastRunAt: true,
  createdAt: true,
  ownerMembershipId: true,
  report: { select: { name: true } },
  owner: { select: { id: true, user: { select: { fullName: true } } } },
  recipients: {
    select: {
      membership: { select: { id: true, user: { select: { fullName: true, email: true } } } },
    },
  },
} satisfies Prisma.ReportScheduleSelect;
type ScheduleRow = Prisma.ReportScheduleGetPayload<{ select: typeof scheduleSelect }>;

const runSelect = {
  id: true,
  reportId: true,
  scheduleId: true,
  generatedByUserId: true,
  requiredPermissions: true,
  format: true,
  periodFrom: true,
  periodTo: true,
  status: true,
  rowCount: true,
  storageKey: true,
  fileName: true,
  sizeBytes: true,
  error: true,
  expiresAt: true,
  createdAt: true,
  report: { select: { name: true } },
  triggeredBy: { select: { id: true, fullName: true } },
  schedule: {
    select: { ownerMembershipId: true, recipients: { select: { membershipId: true } } },
  },
} satisfies Prisma.ReportRunSelect;
type RunRow = Prisma.ReportRunGetPayload<{ select: typeof runSelect }>;

/** JSON column value (validated objects from @hrm/validation). */
const json = (v: object) => v as Prisma.InputJsonValue;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const fmtDay = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
export const periodLabel = (from: string, to: string) =>
  from === to ? fmtDay(from) : `${fmtDay(from)} – ${fmtDay(to)}`;

/** Human summary of a definition for file headers (labels from the catalog). */
function criteria(def: ReportDefinition, labels: Map<string, string>): string[] {
  const l = (k: string) => labels.get(k) ?? k;
  const out: string[] = [];
  if (def.filters.length)
    out.push(
      `Filters: ${def.filters
        .map((f) => {
          const v = Array.isArray(f.value) ? f.value.join(', ') : (f.value ?? '');
          return `${l(f.field)} ${f.op}${v === '' ? '' : ` ${String(v)}`}`;
        })
        .join('; ')}`,
    );
  if (def.groupBy.length)
    out.push(
      `Grouped by: ${def.groupBy.map((g) => (g.bucket ? `${l(g.field)} (${g.bucket})` : l(g.field))).join(', ')}`,
    );
  return out;
}

@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: ReportRunner,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
    private readonly mail: MailService,
    private readonly tasks: AiTaskService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  // ---------------------------------------------------------------------------- catalog

  datasets(principal: AuthPrincipal): ReportDatasetInfo[] {
    return Object.values(DATASETS)
      .filter((d) => canUseDataset(principal, d))
      .map((d) => datasetInfo(principal, d));
  }

  /** Active members, for picking schedule recipients. */
  async recipients(search: string | undefined) {
    const rows = await this.prisma.withTenant((tx) =>
      tx.membership.findMany({
        where: {
          status: 'ACTIVE',
          ...(search
            ? {
                user: {
                  OR: [
                    { fullName: { contains: search, mode: 'insensitive' } },
                    { email: { contains: search, mode: 'insensitive' } },
                  ],
                },
              }
            : {}),
        },
        select: { id: true, user: { select: { fullName: true, email: true } } },
        orderBy: { user: { fullName: 'asc' } },
        take: 50,
      }),
    );
    return rows.map((m) => ({ membershipId: m.id, name: m.user.fullName, email: m.user.email }));
  }

  // ---------------------------------------------------------------------------- ad-hoc

  async run(
    principal: AuthPrincipal,
    input: Out<typeof reportRunSchema>,
  ): Promise<ReportResultDto> {
    const x = await this.runner.execute(
      principal,
      input.dataset,
      input.from,
      input.to,
      input.definition,
    );
    return toDto(x);
  }

  /** Ad-hoc export from the builder: streamed back, audited, not stored. */
  async exportAdHoc(principal: AuthPrincipal, input: Out<typeof reportExportSchema>) {
    const x = await this.runner.execute(
      principal,
      input.dataset,
      input.from,
      input.to,
      input.definition,
    );
    const title = input.title ?? `${x.dataset.label} report`;
    const name = await this.userName(principal.userId);
    const file = await renderExport(
      input.format,
      this.meta(x, title, input.from, input.to, input.definition, name),
      x.result.columns,
      x.result.rows,
    );
    await this.prisma.withTenant((tx) =>
      this.audit.record(tx, {
        action: 'report.exported',
        entityType: 'report',
        metadata: {
          dataset: input.dataset,
          format: input.format,
          from: input.from,
          to: input.to,
          rows: x.result.rows.length,
        },
      }),
    );
    return {
      body: Buffer.from(file.body),
      contentType: file.contentType,
      fileName: exportFileName(title, input.to, file.extension),
    };
  }

  /** AI summary of a grouped result: aggregates only, never rows about people. */
  async summary(
    principal: AuthPrincipal,
    input: Out<typeof reportRunSchema>,
  ): Promise<AiSuggestion<AnalyticsSummary>> {
    if (!input.definition.groupBy.length)
      throw AppException.badRequest('Group the report to get a summary', 'definition.groupBy');
    await this.tasks.ensureAvailable(principal, TASKS.analyticsSummary);
    const x = await this.runner.execute(
      principal,
      input.dataset,
      input.from,
      input.to,
      input.definition,
    );
    const payload = {
      report: x.dataset.label,
      from: input.from,
      to: input.to,
      minGroup: 5,
      columns: x.result.columns.map((c) => ({ key: c.key, label: c.label })),
      rows: x.result.rows.slice(0, 200),
      truncated: x.result.rows.length > 200 || x.result.truncated,
    };
    return this.tasks.run(principal, TASKS.analyticsSummary, [
      { type: 'text', text: wrapUntrusted('report figures', JSON.stringify(payload, null, 2)) },
    ]);
  }

  // ---------------------------------------------------------------------------- saved reports

  private visibleWhere(principal: AuthPrincipal): Prisma.SavedReportWhereInput {
    const ors: Prisma.SavedReportWhereInput[] = [];
    if (principal.membershipId) {
      ors.push({ ownerMembershipId: principal.membershipId });
      ors.push({
        shares: {
          some: { role: { membershipRoles: { some: { membershipId: principal.membershipId } } } },
        },
      });
    }
    if (hasOrganizationWide(principal, P.REPORTS_REPORT_MANAGE)) ors.push({ kind: 'REPORT' });
    if (hasOrganizationWide(principal, P.REPORTS_REGISTER_MANAGE)) ors.push({ kind: 'REGISTER' });
    return { archivedAt: null, OR: ors };
  }

  private canManage(
    principal: AuthPrincipal,
    r: { kind: 'REPORT' | 'REGISTER'; ownerMembershipId: string },
  ): boolean {
    const perm = r.kind === 'REGISTER' ? P.REPORTS_REGISTER_MANAGE : P.REPORTS_REPORT_MANAGE;
    if (hasOrganizationWide(principal, perm)) return true;
    return (
      (principal.grants.get(perm)?.length ?? 0) > 0 &&
      r.ownerMembershipId === principal.membershipId
    );
  }

  private toItem(principal: AuthPrincipal, r: SavedRow): SavedReportItem {
    return {
      id: r.id,
      kind: r.kind,
      name: r.name,
      description: r.description,
      dataset: r.dataset as ReportDatasetId,
      definition: r.definition as unknown as ReportDefinitionDto,
      chart: (r.chart as ReportChartDto | null) ?? null,
      sourceReference: r.sourceReference,
      titleBlock: (r.titleBlock as RegisterTitleBlock | null) ?? null,
      owner: { membershipId: r.owner.id, name: r.owner.user.fullName },
      sharedWithRoles: r.shares.map((s) => s.role),
      canManage: this.canManage(principal, r),
      schedules: r._count.schedules,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async list(
    principal: AuthPrincipal,
    kind: 'REPORT' | 'REGISTER' | undefined,
  ): Promise<SavedReportItem[]> {
    const rows = await this.prisma.withTenant((tx) =>
      tx.savedReport.findMany({
        where: { AND: [this.visibleWhere(principal), kind ? { kind } : {}] },
        select: savedSelect,
        orderBy: { name: 'asc' },
      }),
    );
    return rows.map((r) => this.toItem(principal, r));
  }

  private async findVisible(tx: TenantTransaction, principal: AuthPrincipal, id: string) {
    const r = await tx.savedReport.findFirst({
      where: { AND: [{ id }, this.visibleWhere(principal)] },
      select: savedSelect,
    });
    if (!r) throw AppException.notFound('Report');
    return r;
  }

  async get(principal: AuthPrincipal, id: string): Promise<SavedReportItem> {
    return this.toItem(
      principal,
      await this.prisma.withTenant((tx) => this.findVisible(tx, principal, id)),
    );
  }

  private assertKindPermission(principal: AuthPrincipal, kind: 'REPORT' | 'REGISTER') {
    if (!principal.grants.get(P.REPORTS_REPORT_MANAGE)?.length) throw AppException.forbidden();
    if (kind === 'REGISTER' && !principal.grants.get(P.REPORTS_REGISTER_MANAGE)?.length)
      throw AppException.forbidden('Registers need the register management permission');
  }

  /** The definition must be valid for the author (dataset access and every field). */
  private checkDefinition(
    principal: AuthPrincipal,
    dataset: ReportDatasetId,
    def: ReportDefinition,
  ) {
    // Validated against the catalog (as the author); no data is loaded.
    const d = DATASETS[dataset];
    if (!canUseDataset(principal, d))
      throw AppException.forbidden(`You do not have access to the ${d.label} data`);
    try {
      // A run over no rows also checks the sort keys against the result columns.
      runReport(d.fields(principal), [], def);
    } catch (err) {
      if (err instanceof ReportDefinitionError)
        throw AppException.badRequest(err.message, `definition.${err.path}`);
      throw err;
    }
  }

  async create(
    principal: AuthPrincipal,
    input: Out<typeof savedReportSchema>,
  ): Promise<SavedReportItem> {
    this.assertKindPermission(principal, input.kind);
    if (!principal.membershipId) throw AppException.forbidden();
    this.checkDefinition(principal, input.dataset, input.definition);
    const owner = principal.membershipId;
    const row = await this.prisma.withTenant(async (tx) => {
      const r = await tx.savedReport.create({
        data: {
          organizationId: principal.organizationId ?? '',
          kind: input.kind,
          name: input.name,
          description: input.description,
          dataset: input.dataset,
          definition: json(input.definition),
          chart: input.chart ? json(input.chart) : Prisma.DbNull,
          sourceReference: input.sourceReference,
          titleBlock: input.titleBlock ? json(input.titleBlock) : Prisma.DbNull,
          ownerMembershipId: owner,
        },
        select: savedSelect,
      });
      await this.audit.record(tx, {
        action: input.kind === 'REGISTER' ? 'register.created' : 'report.created',
        entityType: 'saved_report',
        entityId: r.id,
        metadata: { name: r.name, dataset: r.dataset },
      });
      return r;
    });
    return this.toItem(principal, row);
  }

  async update(
    principal: AuthPrincipal,
    id: string,
    input: Out<typeof savedReportSchema>,
  ): Promise<SavedReportItem> {
    this.assertKindPermission(principal, input.kind);
    this.checkDefinition(principal, input.dataset, input.definition);
    const row = await this.prisma.withTenant(async (tx) => {
      const r = await this.findVisible(tx, principal, id);
      if (!this.canManage(principal, r)) throw AppException.forbidden();
      if (r.kind !== input.kind)
        throw AppException.badRequest('A report cannot change between report and register', 'kind');
      const u = await tx.savedReport.update({
        where: { id },
        data: {
          name: input.name,
          description: input.description,
          dataset: input.dataset,
          definition: json(input.definition),
          chart: input.chart ? json(input.chart) : Prisma.DbNull,
          sourceReference: input.sourceReference,
          titleBlock: input.titleBlock ? json(input.titleBlock) : Prisma.DbNull,
        },
        select: savedSelect,
      });
      await this.audit.record(tx, {
        action: r.kind === 'REGISTER' ? 'register.updated' : 'report.updated',
        entityType: 'saved_report',
        entityId: id,
        metadata: { name: u.name, dataset: u.dataset },
      });
      return u;
    });
    return this.toItem(principal, row);
  }

  /** Archives the report and its schedules (runs keep pointing at it). */
  async archive(principal: AuthPrincipal, id: string): Promise<void> {
    await this.prisma.withTenant(async (tx) => {
      const r = await this.findVisible(tx, principal, id);
      if (!this.canManage(principal, r)) throw AppException.forbidden();
      const now = new Date();
      await tx.reportSchedule.updateMany({
        where: { reportId: id, archivedAt: null },
        data: { archivedAt: now, active: false, nextRunAt: null },
      });
      await tx.savedReportShare.deleteMany({ where: { reportId: id } });
      await tx.savedReport.update({ where: { id }, data: { archivedAt: now } });
      await this.audit.record(tx, {
        action: r.kind === 'REGISTER' ? 'register.archived' : 'report.archived',
        entityType: 'saved_report',
        entityId: id,
        metadata: { name: r.name },
      });
    });
  }

  async share(
    principal: AuthPrincipal,
    id: string,
    input: Out<typeof reportShareSchema>,
  ): Promise<SavedReportItem> {
    const row = await this.prisma.withTenant(async (tx) => {
      const r = await this.findVisible(tx, principal, id);
      if (!this.canManage(principal, r)) throw AppException.forbidden();
      const roles = await tx.role.findMany({
        where: { id: { in: input.roleIds }, key: { not: 'client' } },
        select: { id: true, name: true },
      });
      if (roles.length !== new Set(input.roleIds).size)
        throw AppException.badRequest('Choose existing staff roles', 'roleIds');
      await tx.savedReportShare.deleteMany({ where: { reportId: id } });
      if (roles.length)
        await tx.savedReportShare.createMany({
          data: roles.map((role) => ({
            organizationId: principal.organizationId ?? '',
            reportId: id,
            roleId: role.id,
          })),
        });
      await this.audit.record(tx, {
        action: 'report.shared',
        entityType: 'saved_report',
        entityId: id,
        changes: {
          sharedWith: { from: r.shares.map((s) => s.role.name), to: roles.map((x) => x.name) },
        },
      });
      return tx.savedReport.findFirstOrThrow({ where: { id }, select: savedSelect });
    });
    return this.toItem(principal, row);
  }

  /** Runs a saved report as the viewer (sharing never widens access). */
  async runSaved(
    principal: AuthPrincipal,
    id: string,
    input: Out<typeof savedReportRunSchema>,
  ): Promise<ReportResultDto & { report: SavedReportItem }> {
    const report = await this.get(principal, id);
    const x = await this.runner.execute(
      principal,
      report.dataset,
      input.from,
      input.to,
      report.definition,
    );
    return { ...toDto(x), report };
  }

  /** Exports a saved report as the viewer: the file is stored 30 days and the run recorded. */
  async exportSaved(
    principal: AuthPrincipal,
    id: string,
    input: Out<typeof savedReportExportSchema>,
  ): Promise<ReportRunItem> {
    const report = await this.get(principal, id);
    const x = await this.runner.execute(
      principal,
      report.dataset,
      input.from,
      input.to,
      report.definition,
    );
    const runId = await this.storeRun({
      organizationId: principal.organizationId ?? '',
      report,
      executed: x,
      format: input.format,
      from: input.from,
      to: input.to,
      generatedBy: principal.userId,
      triggeredBy: principal.userId,
      scheduleId: null,
    });
    const run = await this.prisma.withTenant((tx) =>
      tx.reportRun.findFirstOrThrow({ where: { id: runId }, select: runSelect }),
    );
    return this.runItem(run);
  }

  // ---------------------------------------------------------------------------- runs & files

  private meta(
    x: Executed,
    title: string,
    from: string,
    to: string,
    def: ReportDefinition,
    generatedBy: string,
    report?: SavedReportItem,
  ): ExportMeta {
    const labels = new Map(x.fields.map((f) => [f.key, f.label]));
    const notes =
      x.result.suppressed > 0
        ? [`${String(x.result.suppressed)} group(s) smaller than 5 are hidden.`]
        : [];
    return {
      title,
      period: periodLabel(from, to),
      criteria: [...criteria(def, labels), ...notes],
      generatedBy,
      generatedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
      sourceReference: report?.sourceReference ?? null,
      titleBlock: report?.titleBlock ?? null,
    };
  }

  private async userName(userId: string): Promise<string> {
    return (
      (
        await this.prisma.withTenant((tx) =>
          tx.membership.findFirst({
            where: { userId },
            select: { user: { select: { fullName: true } } },
          }),
        )
      )?.user.fullName ?? 'HRM Platform'
    );
  }

  private async storeRun(params: {
    organizationId: string;
    report: SavedReportItem;
    executed: Executed;
    format: ReportFormat;
    from: string;
    to: string;
    generatedBy: string;
    triggeredBy: string | null;
    scheduleId: string | null;
  }): Promise<string> {
    const { report, executed: x } = params;
    const name = await this.prisma.withTenant(
      async (tx) =>
        (
          await tx.membership.findFirst({
            where: { userId: params.generatedBy },
            select: { user: { select: { fullName: true } } },
          })
        )?.user.fullName ?? 'HRM Platform',
      { organizationId: params.organizationId },
    );
    const file = await renderExport(
      params.format,
      this.meta(x, report.name, params.from, params.to, report.definition, name, report),
      x.result.columns,
      x.result.rows,
    );
    const id = uuidv7();
    const key = StorageService.tenantKey(params.organizationId, 'reports', id);
    await this.storage.client.send(
      new PutObjectCommand({
        Bucket: this.storage.bucket,
        Key: key,
        Body: file.body,
        ContentType: file.contentType,
        ContentLength: file.body.length,
      }),
    );
    const fileName = exportFileName(report.name, params.to, file.extension);
    await this.prisma.withTenant(
      async (tx) => {
        await tx.reportRun.create({
          data: {
            id,
            organizationId: params.organizationId,
            reportId: report.id,
            scheduleId: params.scheduleId,
            triggeredByUserId: params.triggeredBy,
            generatedByUserId: params.generatedBy,
            requiredPermissions: x.requiredPermissions,
            format: params.format,
            periodFrom: new Date(`${params.from}T00:00:00Z`),
            periodTo: new Date(`${params.to}T00:00:00Z`),
            status: 'SUCCEEDED',
            rowCount: x.result.rows.length,
            storageKey: key,
            fileName,
            sizeBytes: file.body.length,
            expiresAt: new Date(Date.now() + REPORT_FILE_DAYS * 86_400_000),
          },
        });
        await this.audit.record(
          tx,
          {
            action: 'report.exported',
            entityType: 'saved_report',
            entityId: report.id,
            metadata: {
              runId: id,
              format: params.format,
              from: params.from,
              to: params.to,
              rows: x.result.rows.length,
              scheduled: !!params.scheduleId,
            },
          },
          { organizationId: params.organizationId, actorId: params.triggeredBy },
        );
      },
      { organizationId: params.organizationId },
    );
    return id;
  }

  private runItem(r: RunRow): ReportRunItem {
    const live = !!r.storageKey && !!r.expiresAt && r.expiresAt > new Date();
    return {
      id: r.id,
      reportId: r.reportId,
      reportName: r.report.name,
      scheduleId: r.scheduleId,
      triggeredBy: r.triggeredBy
        ? { userId: r.triggeredBy.id, name: r.triggeredBy.fullName }
        : null,
      format: r.format,
      periodFrom: iso(r.periodFrom),
      periodTo: iso(r.periodTo),
      status: r.status,
      rows: r.rowCount,
      fileName: r.fileName,
      sizeBytes: r.sizeBytes,
      error: r.error,
      downloadable: live,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  }

  /** Runs the caller produced, received or scheduled. */
  private runsWhere(principal: AuthPrincipal): Prisma.ReportRunWhereInput {
    const me = principal.membershipId;
    return {
      OR: [
        { generatedByUserId: principal.userId },
        ...(me
          ? [
              { schedule: { ownerMembershipId: me } },
              { schedule: { recipients: { some: { membershipId: me } } } },
            ]
          : []),
      ],
    };
  }

  async runs(
    principal: AuthPrincipal,
    q: { reportId?: string | undefined; scheduleId?: string | undefined },
  ): Promise<ReportRunItem[]> {
    const rows = await this.prisma.withTenant((tx) =>
      tx.reportRun.findMany({
        where: {
          AND: [
            this.runsWhere(principal),
            q.reportId ? { reportId: q.reportId } : {},
            q.scheduleId ? { scheduleId: q.scheduleId } : {},
          ],
        },
        select: runSelect,
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    );
    return rows.map((r) => this.runItem(r));
  }

  async run1(principal: AuthPrincipal, id: string): Promise<ReportRunItem> {
    const r = await this.prisma.withTenant((tx) =>
      tx.reportRun.findFirst({
        where: { AND: [{ id }, this.runsWhere(principal)] },
        select: runSelect,
      }),
    );
    if (!r) throw AppException.notFound('Report file');
    return this.runItem(r);
  }

  /**
   * Download (ADR-022): needs sign-in and the data's permissions. Whoever produced the file needs
   * them at any scope; anyone else (recipients) needs them organization-wide, because the file
   * reflects the producer's access.
   */
  async download(
    principal: AuthPrincipal,
    id: string,
  ): Promise<{ stream: Readable; fileName: string; size: number; contentType: string }> {
    const r = await this.prisma.withTenant(async (tx) => {
      const run = await tx.reportRun.findFirst({
        where: { AND: [{ id }, this.runsWhere(principal)] },
        select: runSelect,
      });
      if (!run) throw AppException.notFound('Report file');
      const own = run.generatedByUserId === principal.userId;
      const perms = run.requiredPermissions as Permission[];
      const ok = own
        ? perms.every((p) => (principal.grants.get(p)?.length ?? 0) > 0)
        : perms.every((p) => hasOrganizationWide(principal, p));
      if (!ok)
        throw AppException.forbidden(
          'You need access to this report’s data (organization-wide) to download it',
        );
      if (!run.storageKey || !run.expiresAt || run.expiresAt <= new Date())
        throw AppException.conflict('This file has expired; run the report again');
      await this.audit.record(tx, {
        action: 'report.downloaded',
        entityType: 'report_run',
        entityId: id,
        metadata: { reportId: run.reportId },
      });
      return run;
    });
    const obj = await this.storage.client.send(
      new GetObjectCommand({ Bucket: this.storage.bucket, Key: r.storageKey ?? '' }),
    );
    if (!obj.Body) throw AppException.notFound('Report file');
    const ext = (r.fileName ?? '').split('.').pop() ?? '';
    return {
      stream: obj.Body as Readable,
      fileName: r.fileName ?? `report.${ext}`,
      size: r.sizeBytes ?? 0,
      contentType:
        r.format === 'CSV'
          ? 'text/csv; charset=utf-8'
          : r.format === 'PDF'
            ? 'application/pdf'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }

  // ---------------------------------------------------------------------------- schedules

  private scheduleItem(s: ScheduleRow, timezone: string): ReportScheduleItem {
    return {
      id: s.id,
      reportId: s.reportId,
      reportName: s.report.name,
      frequency: s.frequency,
      weekday: s.weekday,
      dayOfMonth: s.dayOfMonth,
      hour: s.hour,
      timezone,
      period: s.period as ReportPeriodId,
      format: s.format,
      active: s.active,
      recipients: s.recipients.map((r) => ({
        membershipId: r.membership.id,
        name: r.membership.user.fullName,
        email: r.membership.user.email,
      })),
      owner: { membershipId: s.owner.id, name: s.owner.user.fullName },
      nextRunAt: s.nextRunAt?.toISOString() ?? null,
      lastRunAt: s.lastRunAt?.toISOString() ?? null,
      createdAt: s.createdAt.toISOString(),
    };
  }

  /** Next run instant strictly after `after`, in the organization's time zone. */
  static nextRun(
    rule: {
      frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
      weekday: number | null;
      dayOfMonth: number | null;
      hour: number;
    },
    timeZone: string,
    after: Date = new Date(),
  ): Date {
    const localDay = zonedDate(after, timeZone);
    const localHour = Math.floor(
      (after.getTime() - zonedInstant(localDay, 0, timeZone).getTime()) / 3_600_000,
    );
    const next = nextScheduleLocal(
      rule,
      `${localDay}T${String(Math.max(0, Math.min(23, localHour))).padStart(2, '0')}`,
    );
    const [d = '', h = '0'] = next.split('T');
    return zonedInstant(d, Number(h) * 60, timeZone);
  }

  async schedules(principal: AuthPrincipal, reportId: string): Promise<ReportScheduleItem[]> {
    return this.prisma.withTenant(async (tx) => {
      const r = await this.findVisible(tx, principal, reportId);
      const manage = this.canManage(principal, r);
      const rows = await tx.reportSchedule.findMany({
        where: {
          reportId,
          archivedAt: null,
          ...(manage ? {} : { ownerMembershipId: principal.membershipId ?? '' }),
        },
        select: scheduleSelect,
        orderBy: { createdAt: 'asc' },
      });
      const tz = await orgTimeZone(tx);
      return rows.map((s) => this.scheduleItem(s, tz));
    });
  }

  private async checkRecipients(tx: TenantTransaction, ids: string[]) {
    const n = await tx.membership.count({ where: { id: { in: ids }, status: 'ACTIVE' } });
    if (n !== new Set(ids).size)
      throw AppException.badRequest(
        'Choose active members as recipients',
        'recipientMembershipIds',
      );
  }

  private async setRecipients(
    tx: TenantTransaction,
    principal: AuthPrincipal,
    scheduleId: string,
    ids: string[],
  ) {
    await tx.reportScheduleRecipient.deleteMany({ where: { scheduleId } });
    await tx.reportScheduleRecipient.createMany({
      data: [...new Set(ids)].map((membershipId) => ({
        organizationId: principal.organizationId ?? '',
        scheduleId,
        membershipId,
      })),
    });
  }

  async createSchedule(
    principal: AuthPrincipal,
    reportId: string,
    input: Out<typeof reportScheduleSchema>,
  ): Promise<ReportScheduleItem> {
    if (!principal.membershipId) throw AppException.forbidden();
    const owner = principal.membershipId;
    return this.prisma.withTenant(async (tx) => {
      const r = await this.findVisible(tx, principal, reportId);
      if (!this.canManage(principal, r)) throw AppException.forbidden();
      await this.checkRecipients(tx, input.recipientMembershipIds);
      const tz = await orgTimeZone(tx);
      const s = await tx.reportSchedule.create({
        data: {
          organizationId: principal.organizationId ?? '',
          reportId,
          ownerMembershipId: owner,
          frequency: input.frequency,
          weekday: input.weekday,
          dayOfMonth: input.dayOfMonth,
          hour: input.hour,
          period: input.period,
          format: input.format,
          active: input.active,
          nextRunAt: input.active ? ReportsService.nextRun(input, tz) : null,
        },
        select: { id: true },
      });
      await this.setRecipients(tx, principal, s.id, input.recipientMembershipIds);
      const created = await tx.reportSchedule.findFirstOrThrow({
        where: { id: s.id },
        select: scheduleSelect,
      });
      await this.audit.record(tx, {
        action: 'report.schedule_created',
        entityType: 'report_schedule',
        entityId: s.id,
        metadata: {
          reportId,
          frequency: created.frequency,
          recipients: input.recipientMembershipIds.length,
        },
      });
      return this.scheduleItem(created, tz);
    });
  }

  private async ownSchedule(tx: TenantTransaction, principal: AuthPrincipal, id: string) {
    const s = await tx.reportSchedule.findFirst({
      where: { id, archivedAt: null },
      select: {
        ...scheduleSelect,
        report: { select: { name: true, kind: true, ownerMembershipId: true, archivedAt: true } },
      },
    });
    if (!s || s.report.archivedAt) throw AppException.notFound('Schedule');
    const ok =
      s.ownerMembershipId === principal.membershipId || this.canManage(principal, s.report);
    if (!ok) throw AppException.notFound('Schedule');
    return s;
  }

  async updateSchedule(
    principal: AuthPrincipal,
    id: string,
    input: Out<typeof reportScheduleSchema>,
  ): Promise<ReportScheduleItem> {
    return this.prisma.withTenant(async (tx) => {
      await this.ownSchedule(tx, principal, id);
      await this.checkRecipients(tx, input.recipientMembershipIds);
      const tz = await orgTimeZone(tx);
      await tx.reportSchedule.update({
        where: { id },
        data: {
          frequency: input.frequency,
          weekday: input.weekday,
          dayOfMonth: input.dayOfMonth,
          hour: input.hour,
          period: input.period,
          format: input.format,
          active: input.active,
          nextRunAt: input.active ? ReportsService.nextRun(input, tz) : null,
        },
        select: { id: true },
      });
      await this.setRecipients(tx, principal, id, input.recipientMembershipIds);
      const s = await tx.reportSchedule.findFirstOrThrow({ where: { id }, select: scheduleSelect });
      await this.audit.record(tx, {
        action: 'report.schedule_updated',
        entityType: 'report_schedule',
        entityId: id,
        metadata: { active: s.active, frequency: s.frequency },
      });
      return this.scheduleItem(s, tz);
    });
  }

  async archiveSchedule(principal: AuthPrincipal, id: string): Promise<void> {
    await this.prisma.withTenant(async (tx) => {
      await this.ownSchedule(tx, principal, id);
      await tx.reportSchedule.update({
        where: { id },
        data: { archivedAt: new Date(), active: false, nextRunAt: null },
      });
      await this.audit.record(tx, {
        action: 'report.schedule_archived',
        entityType: 'report_schedule',
        entityId: id,
      });
    });
  }

  // ---------------------------------------------------------------------------- sweeps

  async tenantsWithDueSchedules(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT app.tenants_with_due_report_schedules() AS id`;
    return rows.map((r) => r.id);
  }

  async tenantsWithExpiredFiles(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT app.tenants_with_expired_report_files() AS id`;
    return rows.map((r) => r.id);
  }

  /**
   * Runs one tenant's due schedules AS EACH SCHEDULE'S OWNER with their current access. Each
   * schedule is claimed by moving `next_run_at` forward first, so a crash never double-sends.
   */
  async runDueSchedules(organizationId: string, now = new Date()): Promise<number> {
    const claimed = await this.prisma.withTenant(
      async (tx) => {
        const tz = await orgTimeZone(tx);
        const org = await tx.organization.findFirst({ select: { name: true } });
        const due = await tx.reportSchedule.findMany({
          where: { active: true, archivedAt: null, nextRunAt: { lte: now } },
          select: {
            id: true,
            frequency: true,
            weekday: true,
            dayOfMonth: true,
            hour: true,
            nextRunAt: true,
            period: true,
            format: true,
            reportId: true,
            owner: {
              select: { id: true, status: true, userId: true, user: { select: { email: true } } },
            },
            recipients: {
              select: {
                membership: { select: { status: true, user: { select: { email: true } } } },
              },
            },
          },
          take: 50,
        });
        const mine: typeof due = [];
        for (const s of due) {
          const n = await tx.reportSchedule.updateMany({
            // Moving next_run_at past `now` is the claim; a concurrent sweep then matches nothing.
            where: { id: s.id, active: true, nextRunAt: { lte: now } },
            data: { nextRunAt: ReportsService.nextRun(s, tz, now), lastRunAt: now },
          });
          if (n.count === 1) mine.push(s);
        }
        return { due: mine, tz, orgName: org?.name ?? 'your organization' };
      },
      { organizationId },
    );
    let ran = 0;
    for (const s of claimed.due) {
      const today = zonedDate(now, claimed.tz);
      const { from, to } = resolvePeriod(s.period as ReportPeriod, today);
      const fail = async (reason: string) => {
        await this.prisma.withTenant(
          (tx) =>
            tx.reportRun.create({
              data: {
                organizationId,
                reportId: s.reportId,
                scheduleId: s.id,
                generatedByUserId: s.owner.userId,
                requiredPermissions: [],
                format: s.format,
                periodFrom: new Date(`${from}T00:00:00Z`),
                periodTo: new Date(`${to}T00:00:00Z`),
                status: 'FAILED',
                error: reason.slice(0, 500),
              },
            }),
          { organizationId },
        );
        const report = await this.prisma.withTenant(
          (tx) => tx.savedReport.findFirst({ where: { id: s.reportId }, select: { name: true } }),
          { organizationId },
        );
        if (s.owner.status === 'ACTIVE')
          await this.mail.send({
            to: s.owner.user.email,
            ...reportFailedEmail({
              organizationName: claimed.orgName,
              reportName: report?.name ?? 'Report',
              reason,
              link: `${this.config.APP_WEB_URL}/reports/${s.reportId}`,
            }),
          });
      };
      try {
        const access =
          s.owner.status === 'ACTIVE'
            ? await this.access.resolve(organizationId, s.owner.userId)
            : null;
        if (!access) {
          await fail('The schedule owner is no longer an active member.');
          continue;
        }
        const principal: AuthPrincipal = {
          userId: s.owner.userId,
          sessionId: `schedule:${s.id}`,
          organizationId,
          membershipId: access.membershipId,
          grants: new Map(access.grants),
        };
        const row = await this.prisma.withTenant(
          (tx) =>
            tx.savedReport.findFirst({
              where: { id: s.reportId, archivedAt: null },
              select: savedSelect,
            }),
          { organizationId },
        );
        if (!row) {
          await fail('The report was archived.');
          continue;
        }
        const report = this.toItem(principal, row);
        const executed = await this.runner.execute(
          principal,
          report.dataset,
          from,
          to,
          report.definition,
          {},
          organizationId,
        );
        const runId = await this.storeRun({
          organizationId,
          report,
          executed,
          format: s.format,
          from,
          to,
          generatedBy: s.owner.userId,
          triggeredBy: null,
          scheduleId: s.id,
        });
        for (const r of s.recipients) {
          if (r.membership.status !== 'ACTIVE') continue;
          await this.mail.send({
            to: r.membership.user.email,
            ...reportReadyEmail({
              organizationName: claimed.orgName,
              reportName: report.name,
              period: periodLabel(from, to),
              link: `${this.config.APP_WEB_URL}/reports/runs/${runId}`,
              keepDays: REPORT_FILE_DAYS,
            }),
          });
        }
        ran += 1;
      } catch (err) {
        const reason =
          err instanceof AppException ? err.message : 'The report could not be generated.';
        this.logger.warn(`Scheduled report ${s.id} failed: ${(err as Error).message}`);
        await fail(reason);
      }
    }
    return ran;
  }

  /** Deletes files whose 30 days passed (the run rows stay). */
  async purgeExpiredFiles(organizationId: string, now = new Date()): Promise<number> {
    const rows = await this.prisma.withTenant(
      (tx) =>
        tx.reportRun.findMany({
          where: {
            storageKey: { not: null },
            expiresAt: { lte: now, gt: new Date(now.getTime() - 2 * 86_400_000) },
          },
          select: { storageKey: true },
        }),
      { organizationId },
    );
    for (const r of rows)
      await this.storage.client.send(
        new DeleteObjectCommand({ Bucket: this.storage.bucket, Key: r.storageKey ?? '' }),
      );
    return rows.length;
  }
}

function toDto(x: Executed): ReportResultDto & { suppressed: number } {
  return {
    columns: x.result.columns,
    rows: x.result.rows,
    totalRows: x.result.totalRows,
    truncated: x.result.truncated,
    grouped: x.result.grouped,
    suppressed: x.result.suppressed,
  };
}
