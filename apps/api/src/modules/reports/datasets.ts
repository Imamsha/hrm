import {
  Decimal,
  REPORT_MAX_SOURCE_ROWS,
  type ReportDefinition,
  type ReportField,
  type ReportRow,
  zonedDate,
  zonedInstant,
} from '@hrm/business-rules';
import {
  PERMISSIONS,
  type Permission,
  type ReportDatasetId,
  type ReportDatasetInfo,
} from '@hrm/shared-types';
import { ATTENDANCE_MAX_RANGE_DAYS } from '@hrm/validation';
import { AppException } from '../../common/http/app.exception.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { TenantTransaction } from '../../infrastructure/database/prisma.service.js';
import { type AuthPrincipal, can, hasOrganizationWide } from '../access/principal.js';
import { displayName, employeeScopeWhere, isoDate, toDate } from '../employees/employee-scope.js';
import { evaluateRange, type Subject, subjectOf } from '../time/time-context.js';

/**
 * Report datasets (ADR-022). Each loader returns plain rows for a period AS THE CALLER, using the
 * owning module's access rule. Rows never carry fields outside the catalog.
 */

const P = PERMISSIONS;

export interface DatasetContext {
  tx: TenantTransaction;
  principal: AuthPrincipal;
  from: string;
  to: string;
  /** The organization's time zone: timestamps become local dates. */
  timeZone: string;
  /** Extra restriction on the people behind the rows (dashboards: scope and placement filters). */
  employeeWhere?: Prisma.EmployeeWhereInput;
  /** Dashboard placement filters, for datasets not about employees (recruitment openings). */
  placement?: { companyId?: string; departmentId?: string; branchId?: string };
}

export interface Dataset {
  id: ReportDatasetId;
  label: string;
  description: string;
  periodLabel: string;
  maxRangeDays: number | null;
  /** Module permission; `scoped` datasets accept department/branch/... grants. */
  permission: Permission;
  scoped: boolean;
  fields: (principal: AuthPrincipal) => ReportField[];
  /** Permissions a definition relies on (the module permission plus any sensitive field's). */
  requiredPermissions: (def: ReportDefinition) => Permission[];
  load: (ctx: DatasetContext) => Promise<ReportRow[]>;
}

// ------------------------------------------------------------------------------ helpers

const f = (
  key: string,
  label: string,
  type: ReportField['type'],
  options?: readonly string[],
): ReportField => ({ key, label, type, ...(options ? { options } : {}) });

const YES_NO = ['Yes', 'No'] as const;
const yesNo = (b: boolean) => (b ? 'Yes' : 'No');
const dec = (v: { toString(): string } | null | undefined, places = 2): string | null =>
  v === null || v === undefined ? null : new Decimal(v.toString()).toFixed(places);
const day = (d: Date | null | undefined) => (d ? isoDate(d) : null);

/** Employee columns shared by the people-based datasets (placement at the end of the period). */
const PERSON_FIELDS: ReportField[] = [
  f('employeeNumber', 'Employee number', 'text'),
  f('employeeName', 'Employee', 'text'),
  f('company', 'Company', 'text'),
  f('department', 'Department', 'text'),
  f('branch', 'Branch', 'text'),
  f('designation', 'Designation', 'text'),
  f('employmentType', 'Employment type', 'enum', [
    'FULL_TIME',
    'PART_TIME',
    'CONTRACT',
    'INTERN',
    'CONSULTANT',
  ]),
];

const placementSelect = (at: string) =>
  ({
    where: { effectiveFrom: { lte: toDate(at) } },
    orderBy: { effectiveFrom: 'desc' },
    take: 1,
    select: {
      employmentType: true,
      company: { select: { name: true } },
      department: { select: { name: true } },
      branch: { select: { name: true } },
      designation: { select: { name: true } },
    },
  }) satisfies Prisma.Employee$employmentRecordsArgs;

const personSelect = (at: string) =>
  ({
    employeeNumber: true,
    firstName: true,
    lastName: true,
    preferredName: true,
    employmentRecords: placementSelect(at),
  }) satisfies Prisma.EmployeeSelect;

type PersonRow = Prisma.EmployeeGetPayload<{ select: ReturnType<typeof personSelect> }>;

function person(e: PersonRow): ReportRow {
  const r = e.employmentRecords[0];
  return {
    employeeNumber: e.employeeNumber,
    employeeName: displayName(e),
    company: r?.company.name ?? null,
    department: r?.department?.name ?? null,
    branch: r?.branch?.name ?? null,
    designation: r?.designation?.name ?? null,
    employmentType: r?.employmentType ?? null,
  };
}

/** Employees the caller may see for `permission`, AND the context's extra restriction. */
function peopleWhere(ctx: DatasetContext, permission: Permission): Prisma.EmployeeWhereInput {
  const scope = employeeScopeWhere(ctx.principal, permission, ctx.to);
  if (scope === null) throw AppException.forbidden();
  return { AND: [scope, ctx.employeeWhere ?? {}] };
}

/** Org-wide datasets: only the context's restriction applies to the people behind rows. */
function orgWide(ctx: DatasetContext, permission: Permission): Prisma.EmployeeWhereInput {
  if (!hasOrganizationWide(ctx.principal, permission)) throw AppException.forbidden();
  return ctx.employeeWhere ?? {};
}

/** Local-day bounds of the period as instants. */
function bounds(ctx: DatasetContext): { gte: Date; lt: Date } {
  const next = new Date(toDate(ctx.to).getTime() + 86_400_000);
  return {
    gte: zonedInstant(ctx.from, 0, ctx.timeZone),
    lt: zonedInstant(isoDate(next), 0, ctx.timeZone),
  };
}

const local = (d: Date | null | undefined, tz: string) => (d ? zonedDate(d, tz) : null);
const hoursBetween = (a: Date | null, b: Date | null) =>
  a && b ? new Decimal(b.getTime() - a.getTime()).div(3_600_000).toFixed(1) : null;
const daysBetween = (a: Date | null, b: Date | null) =>
  a && b ? new Decimal(b.getTime() - a.getTime()).div(86_400_000).toFixed(1) : null;

function tooMany(): never {
  throw AppException.badRequest(
    `More than ${REPORT_MAX_SOURCE_ROWS.toLocaleString('en')} rows match; choose a shorter period or add filters`,
  );
}

const take = REPORT_MAX_SOURCE_ROWS + 1;
const capped = <T>(rows: T[]): T[] => (rows.length > REPORT_MAX_SOURCE_ROWS ? tooMany() : rows);

// ------------------------------------------------------------------------------ employees

const PERSONAL_FIELDS = new Set(['gender', 'dateOfBirth']);

const employees: Dataset = {
  id: 'employees',
  label: 'Employees',
  description: 'One row per person employed at any time in the period.',
  periodLabel: 'Employed during',
  maxRangeDays: null,
  permission: P.EMPLOYEES_EMPLOYEE_READ,
  scoped: true,
  fields: (p) => [
    ...PERSON_FIELDS,
    f('status', 'Status', 'enum', ['ACTIVE', 'ON_NOTICE', 'SEPARATED']),
    f('dateOfJoining', 'Date of joining', 'date'),
    f('lastWorkingDate', 'Last working day', 'date'),
    f('separationType', 'Separation type', 'enum', [
      'RESIGNATION',
      'TERMINATION',
      'RETIREMENT',
      'CONTRACT_END',
      'OTHER',
    ]),
    f('joinedInPeriod', 'Joined in period', 'enum', YES_NO),
    f('leftInPeriod', 'Left in period', 'enum', YES_NO),
    f('tenureYears', 'Tenure (years)', 'decimal'),
    ...(can(p, P.EMPLOYEES_PERSONAL_READ)
      ? [
          f('gender', 'Gender', 'enum', ['FEMALE', 'MALE', 'NON_BINARY', 'OTHER', 'UNDISCLOSED']),
          f('dateOfBirth', 'Date of birth', 'date'),
        ]
      : []),
  ],
  requiredPermissions: (def) => {
    const used = [
      ...def.columns,
      ...def.filters.map((x) => x.field),
      ...def.groupBy.map((x) => x.field),
      ...def.aggregates.map((x) => x.field ?? ''),
    ];
    return used.some((k) => PERSONAL_FIELDS.has(k))
      ? [P.EMPLOYEES_EMPLOYEE_READ, P.EMPLOYEES_PERSONAL_READ]
      : [P.EMPLOYEES_EMPLOYEE_READ];
  },
  load: async (ctx) => {
    const personal = can(ctx.principal, P.EMPLOYEES_PERSONAL_READ);
    const rows = capped(
      await ctx.tx.employee.findMany({
        where: {
          AND: [
            peopleWhere(ctx, P.EMPLOYEES_EMPLOYEE_READ),
            { dateOfJoining: { lte: toDate(ctx.to) } },
            { OR: [{ lastWorkingDate: null }, { lastWorkingDate: { gte: toDate(ctx.from) } }] },
          ],
        },
        select: {
          ...personSelect(ctx.to),
          status: true,
          dateOfJoining: true,
          lastWorkingDate: true,
          separationType: true,
          gender: personal,
          dateOfBirth: personal,
        },
        orderBy: { employeeNumber: 'asc' },
        take,
      }),
    );
    return rows.map((e) => {
      const joined = isoDate(e.dateOfJoining);
      const left = e.status === 'SEPARATED' || e.lastWorkingDate ? day(e.lastWorkingDate) : null;
      const end = left && left < ctx.to ? left : ctx.to;
      const tenure = new Decimal(toDate(end).getTime() - e.dateOfJoining.getTime())
        .div(365.25 * 86_400_000)
        .toDecimalPlaces(1);
      return {
        ...person(e),
        status: e.status,
        dateOfJoining: joined,
        lastWorkingDate: day(e.lastWorkingDate),
        separationType: e.separationType ?? null,
        joinedInPeriod: yesNo(joined >= ctx.from && joined <= ctx.to),
        leftInPeriod: yesNo(!!left && left >= ctx.from && left <= ctx.to),
        tenureYears: tenure.isNegative() ? '0.0' : tenure.toFixed(1),
        ...(personal ? { gender: e.gender ?? null, dateOfBirth: day(e.dateOfBirth) } : {}),
      };
    });
  },
};

// ------------------------------------------------------------------------------ attendance

const attendance: Dataset = {
  id: 'attendance',
  label: 'Attendance',
  description: 'One row per employee and day, computed by the attendance engine.',
  periodLabel: 'Attendance date',
  maxRangeDays: ATTENDANCE_MAX_RANGE_DAYS,
  permission: P.ATTENDANCE_RECORD_READ,
  scoped: true,
  fields: () => [
    ...PERSON_FIELDS,
    f('date', 'Date', 'date'),
    f('status', 'Status', 'enum', [
      'PRESENT',
      'HALF_DAY',
      'ABSENT',
      'ON_LEAVE',
      'WEEKLY_OFF',
      'HOLIDAY',
      'PENDING',
    ]),
    f('workedHours', 'Worked hours', 'decimal'),
    f('lateMinutes', 'Late (minutes)', 'number'),
    f('earlyExitMinutes', 'Early exit (minutes)', 'number'),
    f('overtimeHours', 'Overtime hours', 'decimal'),
    f('late', 'Late', 'enum', YES_NO),
    f('missingPunch', 'Missing punch', 'enum', YES_NO),
    f('leaveType', 'Leave type', 'text'),
  ],
  requiredPermissions: () => [P.ATTENDANCE_RECORD_READ],
  load: async (ctx) => {
    const people = await ctx.tx.employee.findMany({
      where: {
        AND: [
          peopleWhere(ctx, P.ATTENDANCE_RECORD_READ),
          { dateOfJoining: { lte: toDate(ctx.to) } },
          { OR: [{ lastWorkingDate: null }, { lastWorkingDate: { gte: toDate(ctx.from) } }] },
        ],
      },
      select: { id: true, ...personSelect(ctx.to) },
      orderBy: { employeeNumber: 'asc' },
    });
    const days =
      Math.round((toDate(ctx.to).getTime() - toDate(ctx.from).getTime()) / 86_400_000) + 1;
    if (people.length * days > REPORT_MAX_SOURCE_ROWS) tooMany();
    const subjects = (await Promise.all(people.map((p) => subjectOf(ctx.tx, p.id)))).filter(
      (s): s is Subject => !!s,
    );
    const result = await evaluateRange(ctx.tx, subjects, ctx.from, ctx.to);
    const out: ReportRow[] = [];
    for (const p of people) {
      const base = person(p);
      for (const d of result.get(p.id) ?? [])
        out.push({
          ...base,
          date: d.date,
          status: d.status,
          workedHours: new Decimal(d.workedMinutes).div(60).toFixed(2),
          lateMinutes: d.lateMinutes,
          earlyExitMinutes: d.earlyExitMinutes,
          overtimeHours: new Decimal(d.overtimeMinutes).div(60).toFixed(2),
          late: yesNo(d.lateMinutes > 0),
          missingPunch: yesNo(d.missingPunch),
          leaveType: d.leave?.type ?? null,
        });
    }
    return out;
  },
};

// ------------------------------------------------------------------------------ leave

const leave: Dataset = {
  id: 'leave',
  label: 'Leave',
  description: 'One row per leave request overlapping the period.',
  periodLabel: 'Leave dates',
  maxRangeDays: null,
  permission: P.LEAVE_REQUEST_READ,
  scoped: true,
  fields: () => [
    ...PERSON_FIELDS,
    f('leaveType', 'Leave type', 'text'),
    f('paid', 'Paid leave', 'enum', YES_NO),
    f('startDate', 'From', 'date'),
    f('endDate', 'To', 'date'),
    f('days', 'Days', 'decimal'),
    f('status', 'Status', 'enum', ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']),
    f('requestedOn', 'Requested on', 'date'),
    f('decidedOn', 'Decided on', 'date'),
    f('turnaroundDays', 'Decision time (days)', 'decimal'),
  ],
  requiredPermissions: () => [P.LEAVE_REQUEST_READ],
  load: async (ctx) => {
    const rows = capped(
      await ctx.tx.leaveRequest.findMany({
        where: {
          employee: peopleWhere(ctx, P.LEAVE_REQUEST_READ),
          startDate: { lte: toDate(ctx.to) },
          endDate: { gte: toDate(ctx.from) },
        },
        select: {
          startDate: true,
          endDate: true,
          days: true,
          status: true,
          createdAt: true,
          decidedAt: true,
          leaveType: { select: { name: true, isPaid: true } },
          employee: { select: personSelect(ctx.to) },
        },
        orderBy: { startDate: 'asc' },
        take,
      }),
    );
    return rows.map((l) => ({
      ...person(l.employee),
      leaveType: l.leaveType.name,
      paid: yesNo(l.leaveType.isPaid),
      startDate: isoDate(l.startDate),
      endDate: isoDate(l.endDate),
      days: dec(l.days, 1),
      status: l.status,
      requestedOn: local(l.createdAt, ctx.timeZone),
      decidedOn: local(l.decidedAt, ctx.timeZone),
      turnaroundDays: daysBetween(l.createdAt, l.decidedAt),
    }));
  },
};

// ------------------------------------------------------------------------------ payroll

const payroll: Dataset = {
  id: 'payroll',
  label: 'Payroll',
  description: 'One row per payslip in finalised payroll runs whose month ends in the period.',
  periodLabel: 'Payroll month',
  maxRangeDays: null,
  permission: P.PAYROLL_RUN_READ,
  scoped: false,
  fields: () => [
    ...PERSON_FIELDS,
    f('payMonth', 'Month', 'date'),
    f('payableDays', 'Payable days', 'decimal'),
    f('lossOfPayDays', 'Loss-of-pay days', 'decimal'),
    f('gross', 'Gross', 'decimal'),
    f('deductions', 'Deductions', 'decimal'),
    f('netPay', 'Net pay', 'decimal'),
    f('employerCost', 'Employer cost', 'decimal'),
  ],
  requiredPermissions: () => [P.PAYROLL_RUN_READ],
  load: async (ctx) => {
    const rows = capped(
      await ctx.tx.payrollResult.findMany({
        where: {
          employee: orgWide(ctx, P.PAYROLL_RUN_READ),
          run: {
            status: 'FINALIZED',
            periodEnd: { gte: toDate(ctx.from), lte: toDate(ctx.to) },
          },
        },
        select: {
          payableDays: true,
          lossOfPayDays: true,
          gross: true,
          totalDeductions: true,
          netPay: true,
          employerCost: true,
          run: { select: { periodStart: true } },
          employee: { select: personSelect(ctx.to) },
        },
        orderBy: [{ run: { periodStart: 'asc' } }],
        take,
      }),
    );
    return rows.map((r) => ({
      ...person(r.employee),
      payMonth: isoDate(r.run.periodStart),
      payableDays: dec(r.payableDays, 1),
      lossOfPayDays: dec(r.lossOfPayDays, 1),
      gross: dec(r.gross),
      deductions: dec(r.totalDeductions),
      netPay: dec(r.netPay),
      employerCost: dec(r.employerCost),
    }));
  },
};

// ------------------------------------------------------------------------------ recruitment

const STAGES = [
  'APPLIED',
  'SCREENING',
  'ASSESSMENT',
  'INTERVIEW',
  'OFFER',
  'HIRED',
  'REJECTED',
  'WITHDRAWN',
] as const;

const recruitment: Dataset = {
  id: 'recruitment',
  label: 'Recruitment',
  description: 'One row per job application received in the period.',
  periodLabel: 'Applied on',
  maxRangeDays: null,
  permission: P.RECRUITMENT_CANDIDATE_READ,
  scoped: false,
  fields: () => [
    f('opening', 'Opening', 'text'),
    f('company', 'Company', 'text'),
    f('department', 'Department', 'text'),
    f('branch', 'Branch', 'text'),
    f('source', 'Source', 'enum', ['CAREER_PORTAL', 'REFERRAL', 'AGENCY', 'DIRECT', 'OTHER']),
    f('stage', 'Stage', 'enum', STAGES),
    f('appliedOn', 'Applied on', 'date'),
    f('hiredOn', 'Hired on', 'date'),
    f('daysToHire', 'Days to hire', 'decimal'),
  ],
  requiredPermissions: () => [P.RECRUITMENT_CANDIDATE_READ],
  load: async (ctx) => {
    if (!hasOrganizationWide(ctx.principal, P.RECRUITMENT_CANDIDATE_READ))
      throw AppException.forbidden();
    const rows = capped(
      await ctx.tx.jobApplication.findMany({
        where: {
          appliedAt: bounds(ctx),
          ...(ctx.placement ? { opening: ctx.placement } : {}),
        },
        select: {
          stage: true,
          appliedAt: true,
          candidate: { select: { source: true } },
          opening: {
            select: {
              title: true,
              company: { select: { name: true } },
              department: { select: { name: true } },
              branch: { select: { name: true } },
            },
          },
          events: {
            where: { toStage: 'HIRED' },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { createdAt: true },
          },
        },
        orderBy: { appliedAt: 'asc' },
        take,
      }),
    );
    return rows.map((a) => {
      const hired = a.stage === 'HIRED' ? (a.events[0]?.createdAt ?? null) : null;
      return {
        opening: a.opening.title,
        company: a.opening.company.name,
        department: a.opening.department?.name ?? null,
        branch: a.opening.branch?.name ?? null,
        source: a.candidate.source,
        stage: a.stage,
        appliedOn: local(a.appliedAt, ctx.timeZone),
        hiredOn: local(hired, ctx.timeZone),
        daysToHire: daysBetween(a.appliedAt, hired),
      };
    });
  },
};

// ------------------------------------------------------------------------------ expenses

const expenses: Dataset = {
  id: 'expenses',
  label: 'Expenses',
  description: 'One row per expense item dated in the period (submitted claims only).',
  periodLabel: 'Expense date',
  maxRangeDays: null,
  permission: P.EXPENSES_CLAIM_READ,
  scoped: false,
  fields: () => [
    ...PERSON_FIELDS,
    f('claim', 'Claim', 'text'),
    f('claimStatus', 'Claim status', 'enum', [
      'SUBMITTED',
      'MANAGER_APPROVED',
      'FINANCE_APPROVED',
      'REIMBURSED',
      'REJECTED',
      'CANCELLED',
    ]),
    f('category', 'Category', 'text'),
    f('date', 'Date', 'date'),
    f('merchant', 'Merchant', 'text'),
    f('amount', 'Amount', 'decimal'),
    f('approvedAmount', 'Approved amount', 'decimal'),
    f('submittedOn', 'Submitted on', 'date'),
  ],
  requiredPermissions: () => [P.EXPENSES_CLAIM_READ],
  load: async (ctx) => {
    const rows = capped(
      await ctx.tx.expenseItem.findMany({
        where: {
          date: { gte: toDate(ctx.from), lte: toDate(ctx.to) },
          claim: { status: { not: 'DRAFT' }, employee: orgWide(ctx, P.EXPENSES_CLAIM_READ) },
        },
        select: {
          date: true,
          merchant: true,
          amount: true,
          approvedAmount: true,
          category: { select: { name: true } },
          claim: {
            select: {
              title: true,
              status: true,
              submittedAt: true,
              employee: { select: personSelect(ctx.to) },
            },
          },
        },
        orderBy: { date: 'asc' },
        take,
      }),
    );
    return rows.map((i) => ({
      ...person(i.claim.employee),
      claim: i.claim.title,
      claimStatus: i.claim.status,
      category: i.category.name,
      date: isoDate(i.date),
      merchant: i.merchant ?? null,
      amount: dec(i.amount),
      approvedAmount: dec(i.approvedAmount),
      submittedOn: local(i.claim.submittedAt, ctx.timeZone),
    }));
  },
};

// ------------------------------------------------------------------------------ helpdesk

const helpdesk: Dataset = {
  id: 'helpdesk',
  label: 'Helpdesk',
  description:
    'One row per ticket raised in the period, in categories the caller works (confidential categories only for their agents).',
  periodLabel: 'Raised on',
  maxRangeDays: null,
  permission: P.HELPDESK_TICKET_MANAGE,
  scoped: false,
  fields: () => [
    f('number', 'Ticket', 'text'),
    f('category', 'Category', 'text'),
    f('priority', 'Priority', 'enum', ['LOW', 'MEDIUM', 'HIGH', 'URGENT']),
    f('status', 'Status', 'enum', [
      'OPEN',
      'IN_PROGRESS',
      'WAITING_ON_REQUESTER',
      'RESOLVED',
      'CLOSED',
    ]),
    f('requesterDepartment', 'Requester department', 'text'),
    f('raisedOn', 'Raised on', 'date'),
    f('resolvedOn', 'Resolved on', 'date'),
    f('firstResponseHours', 'First response (hours)', 'decimal'),
    f('resolutionHours', 'Resolution (hours)', 'decimal'),
    f('slaBreached', 'Resolution SLA breached', 'enum', YES_NO),
    f('rating', 'Rating', 'number'),
  ],
  requiredPermissions: () => [P.HELPDESK_TICKET_MANAGE],
  load: async (ctx) => {
    if (!hasOrganizationWide(ctx.principal, P.HELPDESK_TICKET_MANAGE))
      throw AppException.forbidden();
    const me = ctx.principal.membershipId
      ? ((
          await ctx.tx.employee.findFirst({
            where: { membershipId: ctx.principal.membershipId },
            select: { id: true },
          })
        )?.id ?? null)
      : null;
    const mine = me
      ? (
          await ctx.tx.helpdeskAgent.findMany({
            where: { employeeId: me },
            select: { categoryId: true },
          })
        ).map((a) => a.categoryId)
      : [];
    const now = new Date();
    const rows = capped(
      await ctx.tx.ticket.findMany({
        where: {
          createdAt: bounds(ctx),
          OR: [
            { categoryId: { in: mine } },
            ...(me ? [{ assigneeEmployeeId: me }] : []),
            { category: { confidential: false } },
          ],
          ...(ctx.employeeWhere ? { requester: ctx.employeeWhere } : {}),
        },
        select: {
          number: true,
          priority: true,
          status: true,
          createdAt: true,
          firstRespondedAt: true,
          resolvedAt: true,
          resolutionDue: true,
          rating: true,
          category: { select: { name: true } },
          requester: {
            select: {
              employmentRecords: {
                where: { effectiveFrom: { lte: toDate(ctx.to) } },
                orderBy: { effectiveFrom: 'desc' },
                take: 1,
                select: { department: { select: { name: true } } },
              },
            },
          },
        },
        orderBy: { createdAt: 'asc' },
        take,
      }),
    );
    return rows.map((t) => ({
      number: t.number,
      category: t.category.name,
      priority: t.priority,
      status: t.status,
      requesterDepartment: t.requester.employmentRecords[0]?.department?.name ?? null,
      raisedOn: local(t.createdAt, ctx.timeZone),
      resolvedOn: local(t.resolvedAt, ctx.timeZone),
      firstResponseHours: hoursBetween(t.createdAt, t.firstRespondedAt),
      resolutionHours: hoursBetween(t.createdAt, t.resolvedAt),
      slaBreached: t.resolutionDue ? yesNo((t.resolvedAt ?? now) > t.resolutionDue) : null,
      rating: t.rating ?? null,
    }));
  },
};

// ------------------------------------------------------------------------------ learning

const learning: Dataset = {
  id: 'learning',
  label: 'Learning',
  description: 'One row per course enrollment created in the period.',
  periodLabel: 'Enrolled on',
  maxRangeDays: null,
  permission: P.LEARNING_ASSIGNMENT_MANAGE,
  scoped: false,
  fields: () => [
    ...PERSON_FIELDS,
    f('courseCode', 'Course code', 'text'),
    f('course', 'Course', 'text'),
    f('source', 'Source', 'enum', ['SELF', 'ASSIGNED', 'PATH']),
    f('status', 'Status', 'enum', ['ENROLLED', 'IN_PROGRESS', 'COMPLETED', 'WITHDRAWN']),
    f('enrolledOn', 'Enrolled on', 'date'),
    f('dueOn', 'Due on', 'date'),
    f('completedOn', 'Completed on', 'date'),
    f('overdue', 'Overdue', 'enum', YES_NO),
    f('scorePercent', 'Score %', 'decimal'),
  ],
  requiredPermissions: () => [P.LEARNING_ASSIGNMENT_MANAGE],
  load: async (ctx) => {
    const today = zonedDate(new Date(), ctx.timeZone);
    const rows = capped(
      await ctx.tx.enrollment.findMany({
        where: {
          createdAt: bounds(ctx),
          employee: orgWide(ctx, P.LEARNING_ASSIGNMENT_MANAGE),
        },
        select: {
          source: true,
          status: true,
          createdAt: true,
          dueOn: true,
          completedAt: true,
          scorePercent: true,
          course: { select: { code: true, title: true } },
          employee: { select: personSelect(ctx.to) },
        },
        orderBy: { createdAt: 'asc' },
        take,
      }),
    );
    return rows.map((e) => {
      const due = day(e.dueOn);
      const completed = local(e.completedAt, ctx.timeZone);
      const open = e.status === 'ENROLLED' || e.status === 'IN_PROGRESS';
      return {
        ...person(e.employee),
        courseCode: e.course.code,
        course: e.course.title,
        source: e.source,
        status: e.status,
        enrolledOn: local(e.createdAt, ctx.timeZone),
        dueOn: due,
        completedOn: completed,
        overdue: yesNo(!!due && (open ? today > due : !!completed && completed > due)),
        scorePercent: dec(e.scorePercent, 1),
      };
    });
  },
};

// ------------------------------------------------------------------------------ registry

export const DATASETS: Record<ReportDatasetId, Dataset> = {
  employees,
  attendance,
  leave,
  payroll,
  recruitment,
  expenses,
  helpdesk,
  learning,
};

/** The caller can use the dataset at all (scoped datasets accept any scope). */
export function canUseDataset(principal: AuthPrincipal, d: Dataset): boolean {
  return d.scoped
    ? (principal.grants.get(d.permission)?.length ?? 0) > 0
    : hasOrganizationWide(principal, d.permission);
}

export function datasetInfo(principal: AuthPrincipal, d: Dataset): ReportDatasetInfo {
  return {
    id: d.id,
    label: d.label,
    description: d.description,
    periodLabel: d.periodLabel,
    maxRangeDays: d.maxRangeDays,
    fields: d.fields(principal),
  };
}
