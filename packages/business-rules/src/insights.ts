/**
 * Workforce insights (Phase 12b, ADR-021): aggregate-only figures for a date range. No figure is
 * ever produced for one person, and departments smaller than the minimum group size are merged
 * into "Other" (and hidden if that group is still too small).
 */
import { Decimal } from './money.js';

export const INSIGHTS_MIN_GROUP = 5;

export interface InsightEmployee {
  departmentId: string | null;
  /** YYYY-MM-DD */
  joinedOn: string;
  /** Last working day for people who left, YYYY-MM-DD; null while employed. */
  leftOn: string | null;
}

export interface InsightLeave {
  departmentId: string | null;
  /** Approved leave days starting in the range (decimal string). */
  days: string;
}

export interface InsightApplication {
  stage: string;
}

export interface InsightTicket {
  /** Hours from opening to resolution, or null while unresolved. */
  resolutionHours: number | null;
}

export interface InsightsInput {
  from: string;
  to: string;
  departments: readonly { id: string; name: string }[];
  employees: readonly InsightEmployee[];
  leave: readonly InsightLeave[];
  applications: readonly InsightApplication[];
  tickets: readonly InsightTicket[];
  minGroup?: number;
}

export interface InsightGroup {
  department: string;
  /** True when the group is below the minimum size: no figures are shown. */
  hidden: boolean;
  headcount: number | null;
  joiners: number | null;
  leavers: number | null;
  attritionPercent: string | null;
  leaveDaysPerPerson: string | null;
}

export interface WorkforceInsights {
  from: string;
  to: string;
  minGroup: number;
  headcountStart: number;
  headcountEnd: number;
  joiners: number;
  leavers: number;
  attritionPercent: string | null;
  leaveDaysPerPerson: string | null;
  byDepartment: InsightGroup[];
  hiring: {
    applications: number;
    hired: number;
    rejected: number;
    inProgress: number;
    hireRatePercent: string | null;
  };
  helpdesk: { opened: number; resolved: number; medianResolutionHours: number | null };
}

const employedOn = (e: InsightEmployee, day: string) =>
  e.joinedOn <= day && (e.leftOn === null || e.leftOn >= day);

/** Leavers ÷ average headcount × 100, one decimal; null when nobody was employed. */
export function attritionPercent(leavers: number, start: number, end: number): string | null {
  const avg = new Decimal(start + end).div(2);
  if (avg.isZero()) return null;
  return new Decimal(leavers).div(avg).mul(100).toFixed(1);
}

function figures(
  employees: readonly InsightEmployee[],
  leaveDays: Decimal,
  from: string,
  to: string,
) {
  const start = employees.filter((e) => employedOn(e, from)).length;
  const end = employees.filter((e) => employedOn(e, to)).length;
  const joiners = employees.filter((e) => e.joinedOn >= from && e.joinedOn <= to).length;
  const leavers = employees.filter(
    (e) => e.leftOn !== null && e.leftOn >= from && e.leftOn <= to,
  ).length;
  const people = employees.filter(
    (e) => e.joinedOn <= to && (e.leftOn === null || e.leftOn >= from),
  ).length;
  return {
    start,
    end,
    joiners,
    leavers,
    attritionPercent: attritionPercent(leavers, start, end),
    leaveDaysPerPerson: people ? leaveDays.div(people).toFixed(1) : null,
    people,
  };
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const m = s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
  return Math.round(m * 10) / 10;
}

export function workforceInsights(input: InsightsInput): WorkforceInsights {
  const min = input.minGroup ?? INSIGHTS_MIN_GROUP;
  const sumDays = (rows: readonly InsightLeave[]) =>
    rows.reduce((acc, r) => acc.add(new Decimal(r.days)), new Decimal(0));
  const all = figures(input.employees, sumDays(input.leave), input.from, input.to);

  // A department's size is the number of people employed in it at any point in the range.
  const OTHER = '__other__';
  const size = new Map<string, number>();
  for (const e of input.employees) {
    if (!(e.joinedOn <= input.to && (e.leftOn === null || e.leftOn >= input.from))) continue;
    const k = e.departmentId ?? OTHER;
    size.set(k, (size.get(k) ?? 0) + 1);
  }
  const groupOf = (dept: string | null) => {
    const k = dept ?? OTHER;
    return (size.get(k) ?? 0) >= min && k !== OTHER ? k : OTHER;
  };
  const names = new Map(input.departments.map((d) => [d.id, d.name]));
  const keys = [...new Set([...size.keys()].map((k) => groupOf(k === OTHER ? null : k)))];
  const byDepartment = keys
    .map((k): InsightGroup => {
      const emps = input.employees.filter((e) => groupOf(e.departmentId) === k);
      const f = figures(
        emps,
        sumDays(input.leave.filter((l) => groupOf(l.departmentId) === k)),
        input.from,
        input.to,
      );
      const label = k === OTHER ? 'Other' : (names.get(k) ?? 'Other');
      if (f.people < min)
        return {
          department: label,
          hidden: true,
          headcount: null,
          joiners: null,
          leavers: null,
          attritionPercent: null,
          leaveDaysPerPerson: null,
        };
      return {
        department: label,
        hidden: false,
        headcount: f.end,
        joiners: f.joiners,
        leavers: f.leavers,
        attritionPercent: f.attritionPercent,
        leaveDaysPerPerson: f.leaveDaysPerPerson,
      };
    })
    .sort((a, b) =>
      a.department === 'Other'
        ? 1
        : b.department === 'Other'
          ? -1
          : a.department.localeCompare(b.department),
    );

  const hired = input.applications.filter((a) => a.stage === 'HIRED').length;
  const rejected = input.applications.filter(
    (a) => a.stage === 'REJECTED' || a.stage === 'WITHDRAWN',
  ).length;
  const decided = hired + rejected;
  const resolved = input.tickets
    .map((t) => t.resolutionHours)
    .filter((h): h is number => h !== null);

  return {
    from: input.from,
    to: input.to,
    minGroup: min,
    headcountStart: all.start,
    headcountEnd: all.end,
    joiners: all.joiners,
    leavers: all.leavers,
    attritionPercent: all.attritionPercent,
    leaveDaysPerPerson: all.leaveDaysPerPerson,
    byDepartment,
    hiring: {
      applications: input.applications.length,
      hired,
      rejected,
      inProgress: input.applications.length - decided,
      hireRatePercent: decided ? new Decimal(hired).div(decided).mul(100).toFixed(1) : null,
    },
    helpdesk: {
      opened: input.tickets.length,
      resolved: resolved.length,
      medianResolutionHours: median(resolved),
    },
  };
}
