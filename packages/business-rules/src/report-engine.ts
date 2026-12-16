/**
 * Report engine (Phase 13, ADR-022): filters, groups, aggregates and sorts plain rows from a
 * dataset, against that dataset's field catalog. Pure and in-memory. Decimal fields are summed
 * and averaged with Decimal, never JS numbers. Unknown fields are rejected, never ignored.
 */
import { Decimal } from './money.js';

export type ReportFieldType = 'text' | 'number' | 'decimal' | 'date' | 'enum';

export interface ReportField {
  key: string;
  label: string;
  type: ReportFieldType;
  /** Allowed values of an `enum` field. */
  options?: readonly string[];
}

/** A cell: text, a number, a decimal string ("1234.50"), a date "YYYY-MM-DD", or empty. */
export type ReportCell = string | number | null;
export type ReportRow = Record<string, ReportCell>;

export const REPORT_FILTER_OPS = [
  'eq',
  'neq',
  'in',
  'contains',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'empty',
  'notEmpty',
] as const;
export type ReportFilterOp = (typeof REPORT_FILTER_OPS)[number];

export interface ReportFilter {
  field: string;
  op: ReportFilterOp;
  /** One value, or a list for `in` / two values for `between`. */
  value?: string | number | (string | number)[];
}

export const DATE_BUCKETS = ['day', 'month', 'quarter', 'year'] as const;
export type DateBucket = (typeof DATE_BUCKETS)[number];

export interface ReportGroupBy {
  field: string;
  /** Date fields only: how dates are grouped (default `day`). */
  bucket?: DateBucket;
}

export const AGGREGATE_FNS = ['count', 'countDistinct', 'sum', 'avg', 'min', 'max'] as const;
export type AggregateFn = (typeof AGGREGATE_FNS)[number];

export interface ReportAggregate {
  fn: AggregateFn;
  /** Not used by `count`. */
  field?: string;
}

export interface ReportSort {
  key: string;
  dir: 'asc' | 'desc';
}

export interface ReportDefinition {
  /** Columns shown when the report is not grouped. */
  columns: string[];
  filters: ReportFilter[];
  groupBy: ReportGroupBy[];
  aggregates: ReportAggregate[];
  sort: ReportSort[];
  limit?: number;
}

export interface ReportResultColumn {
  key: string;
  label: string;
  type: ReportFieldType;
}

export interface ReportResult {
  columns: ReportResultColumn[];
  rows: ReportRow[];
  /** Rows before the limit was applied. */
  totalRows: number;
  /** The limit cut rows off. */
  truncated: boolean;
  grouped: boolean;
}

export const REPORT_MAX_SOURCE_ROWS = 100_000;
export const REPORT_MAX_OUTPUT_ROWS = 10_000;

export class ReportDefinitionError extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(message);
    this.name = 'ReportDefinitionError';
  }
}

const AGG_LABEL: Record<AggregateFn, string> = {
  count: 'Count',
  countDistinct: 'Distinct',
  sum: 'Sum of',
  avg: 'Average',
  min: 'Lowest',
  max: 'Highest',
};

export const aggregateKey = (a: ReportAggregate) =>
  a.fn === 'count' ? 'count' : `${a.fn}_${a.field ?? ''}`;

export const groupKey = (g: ReportGroupBy) => (g.bucket ? `${g.field}__${g.bucket}` : g.field);

/** Checks a definition against the catalog; throws `ReportDefinitionError` with a path. */
export function validateReportDefinition(
  fields: readonly ReportField[],
  def: ReportDefinition,
): Map<string, ReportField> {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const need = (key: string | undefined, path: string): ReportField => {
    const f = key ? byKey.get(key) : undefined;
    if (!f) throw new ReportDefinitionError(`Unknown field "${key ?? ''}"`, path);
    return f;
  };
  def.columns.forEach((c, i) => need(c, `columns.${String(i)}`));
  def.filters.forEach((flt, i) => {
    const f = need(flt.field, `filters.${String(i)}.field`);
    const path = `filters.${String(i)}.value`;
    const v = flt.value;
    if (flt.op === 'empty' || flt.op === 'notEmpty') return;
    if (v === undefined) throw new ReportDefinitionError('Enter a value', path);
    if (flt.op === 'in' && !Array.isArray(v))
      throw new ReportDefinitionError('Choose one or more values', path);
    if (flt.op === 'between' && (!Array.isArray(v) || v.length !== 2))
      throw new ReportDefinitionError('Enter a from and a to value', path);
    if (flt.op !== 'in' && flt.op !== 'between' && Array.isArray(v))
      throw new ReportDefinitionError('Enter one value', path);
    if (
      ['gt', 'gte', 'lt', 'lte', 'between'].includes(flt.op) &&
      (f.type === 'text' || f.type === 'enum')
    )
      throw new ReportDefinitionError('Comparisons need a number or date field', path);
    if (flt.op === 'contains' && f.type !== 'text')
      throw new ReportDefinitionError('"Contains" needs a text field', path);
  });
  if (def.groupBy.length > 2)
    throw new ReportDefinitionError('Group by at most two fields', 'groupBy');
  def.groupBy.forEach((g, i) => {
    const f = need(g.field, `groupBy.${String(i)}.field`);
    if (g.bucket && f.type !== 'date')
      throw new ReportDefinitionError(
        'Only dates can be grouped by period',
        `groupBy.${String(i)}`,
      );
  });
  def.aggregates.forEach((a, i) => {
    if (a.fn === 'count') return;
    const f = need(a.field, `aggregates.${String(i)}.field`);
    if ((a.fn === 'sum' || a.fn === 'avg') && f.type !== 'number' && f.type !== 'decimal')
      throw new ReportDefinitionError(
        'Sum and average need a number field',
        `aggregates.${String(i)}`,
      );
  });
  if (def.groupBy.length && !def.aggregates.length)
    throw new ReportDefinitionError('Add at least one total to a grouped report', 'aggregates');
  if (!def.groupBy.length && !def.columns.length)
    throw new ReportDefinitionError('Choose at least one column', 'columns');
  return byKey;
}

// ------------------------------------------------------------------------------ filters

function compare(a: ReportCell, b: ReportCell, type: ReportFieldType): number {
  if (a === null && b === null) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  if (type === 'decimal') return new Decimal(a).cmp(new Decimal(b));
  if (type === 'number') return Number(a) - Number(b);
  return String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true });
}

function matches(row: ReportRow, flt: ReportFilter, f: ReportField): boolean {
  const v = row[f.key] ?? null;
  const empty = v === null || v === '';
  switch (flt.op) {
    case 'empty':
      return empty;
    case 'notEmpty':
      return !empty;
    case 'eq':
      return !empty && compare(v, flt.value as ReportCell, f.type) === 0;
    case 'neq':
      return empty || compare(v, flt.value as ReportCell, f.type) !== 0;
    case 'in':
      return !empty && (flt.value as ReportCell[]).some((x) => compare(v, x, f.type) === 0);
    case 'contains':
      return !empty && String(v).toLowerCase().includes(String(flt.value).toLowerCase());
    case 'gt':
      return !empty && compare(v, flt.value as ReportCell, f.type) > 0;
    case 'gte':
      return !empty && compare(v, flt.value as ReportCell, f.type) >= 0;
    case 'lt':
      return !empty && compare(v, flt.value as ReportCell, f.type) < 0;
    case 'lte':
      return !empty && compare(v, flt.value as ReportCell, f.type) <= 0;
    case 'between': {
      const [lo, hi] = flt.value as ReportCell[];
      return !empty && compare(v, lo ?? null, f.type) >= 0 && compare(v, hi ?? null, f.type) <= 0;
    }
  }
}

/** Buckets a `YYYY-MM-DD` date: `2026-03` (month), `2026-Q1` (quarter), `2026` (year). */
export function bucketDate(date: string, bucket: DateBucket): string {
  if (bucket === 'day') return date;
  const [y = '', m = '01'] = date.split('-');
  if (bucket === 'month') return `${y}-${m}`;
  if (bucket === 'year') return y;
  return `${y}-Q${String(Math.floor((Number(m) - 1) / 3) + 1)}`;
}

// ------------------------------------------------------------------------------ run

export function runReport(
  fields: readonly ReportField[],
  rows: readonly ReportRow[],
  def: ReportDefinition,
  maxRows = REPORT_MAX_OUTPUT_ROWS,
): ReportResult {
  const byKey = validateReportDefinition(fields, def);
  if (rows.length > REPORT_MAX_SOURCE_ROWS)
    throw new ReportDefinitionError(
      `More than ${REPORT_MAX_SOURCE_ROWS.toLocaleString('en')} rows match; choose a shorter period or add filters`,
      'filters',
    );
  const filtered = rows.filter((r) =>
    def.filters.every((flt) => matches(r, flt, byKey.get(flt.field) as ReportField)),
  );
  const grouped = def.groupBy.length > 0;
  let columns: ReportResultColumn[];
  let out: ReportRow[];
  if (!grouped) {
    columns = def.columns.map((k) => {
      const f = byKey.get(k) as ReportField;
      return { key: f.key, label: f.label, type: f.type };
    });
    out = filtered.map((r) => Object.fromEntries(def.columns.map((k) => [k, r[k] ?? null])));
  } else {
    ({ columns, rows: out } = group(filtered, def, byKey));
  }
  const limit = Math.min(def.limit ?? maxRows, maxRows);
  const types = new Map(columns.map((c) => [c.key, c.type]));
  if (def.sort.length) {
    for (const s of def.sort)
      if (!types.has(s.key)) throw new ReportDefinitionError(`Cannot sort by "${s.key}"`, 'sort');
    out.sort((a, b) => {
      for (const s of def.sort) {
        const c = compare(a[s.key] ?? null, b[s.key] ?? null, types.get(s.key) ?? 'text');
        if (c !== 0) return s.dir === 'asc' ? c : -c;
      }
      return 0;
    });
  }
  return {
    columns,
    rows: out.slice(0, limit),
    totalRows: out.length,
    truncated: out.length > limit,
    grouped,
  };
}

function group(
  rows: readonly ReportRow[],
  def: ReportDefinition,
  byKey: Map<string, ReportField>,
): { columns: ReportResultColumn[]; rows: ReportRow[] } {
  const groups = new Map<string, { keys: ReportCell[]; members: ReportRow[] }>();
  for (const r of rows) {
    const keys = def.groupBy.map((g) => {
      const v = r[g.field] ?? null;
      return v !== null && g.bucket ? bucketDate(String(v), g.bucket) : v;
    });
    const id = JSON.stringify(keys);
    const entry = groups.get(id) ?? { keys, members: [] };
    entry.members.push(r);
    groups.set(id, entry);
  }
  const columns: ReportResultColumn[] = [
    ...def.groupBy.map((g) => {
      const f = byKey.get(g.field) as ReportField;
      return {
        key: groupKey(g),
        label: g.bucket && g.bucket !== 'day' ? `${f.label} (${g.bucket})` : f.label,
        type: g.bucket && g.bucket !== 'day' ? ('text' as const) : f.type,
      };
    }),
    ...def.aggregates.map((a) => {
      const f = a.field ? byKey.get(a.field) : undefined;
      const label = a.fn === 'count' ? 'Count' : `${AGG_LABEL[a.fn]} ${f?.label ?? ''}`.trim();
      const type: ReportFieldType =
        a.fn === 'count' || a.fn === 'countDistinct'
          ? 'number'
          : a.fn === 'avg'
            ? f?.type === 'decimal'
              ? 'decimal'
              : 'number'
            : (f?.type ?? 'number');
      return { key: aggregateKey(a), label, type };
    }),
  ];
  const out = [...groups.values()].map(({ keys, members }) => {
    const row: ReportRow = {};
    def.groupBy.forEach((g, i) => {
      row[groupKey(g)] = keys[i] ?? null;
    });
    for (const a of def.aggregates) row[aggregateKey(a)] = aggregate(members, a, byKey);
    return row;
  });
  return { columns, rows: out };
}

function aggregate(
  rows: readonly ReportRow[],
  a: ReportAggregate,
  byKey: Map<string, ReportField>,
): ReportCell {
  if (a.fn === 'count') return rows.length;
  const f = byKey.get(a.field ?? '') as ReportField;
  const values = rows
    .map((r) => r[f.key] ?? null)
    .filter((v): v is string | number => v !== null && v !== '');
  if (a.fn === 'countDistinct') return new Set(values.map(String)).size;
  if (!values.length) return null;
  if (a.fn === 'min' || a.fn === 'max') {
    const sorted = [...values].sort((x, y) => compare(x, y, f.type));
    return (a.fn === 'min' ? sorted[0] : sorted.at(-1)) ?? null;
  }
  if (f.type === 'decimal') {
    const sum = values.reduce<Decimal>((s, v) => s.plus(new Decimal(v)), new Decimal(0));
    return a.fn === 'sum' ? sum.toFixed(2) : sum.div(values.length).toFixed(2);
  }
  const sum = values.reduce<number>((s, v) => s + Number(v), 0);
  return a.fn === 'sum' ? sum : Math.round((sum / values.length) * 100) / 100;
}

// ------------------------------------------------------------------------------ CSV

/** Text that spreadsheet programs would run as a formula gets a leading apostrophe. */
function safeCell(v: ReportCell): string {
  if (v === null) return '';
  const s = String(v);
  const guarded = typeof v === 'string' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

const BOM = String.fromCharCode(0xfeff);

/** RFC 4180 CSV with a UTF-8 BOM (Excel opens it with the right encoding). */
export function toCsv(columns: readonly ReportResultColumn[], rows: readonly ReportRow[]): string {
  const lines = [columns.map((c) => safeCell(c.label)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => safeCell(r[c.key] ?? null)).join(','));
  return `${BOM}${lines.join('\r\n')}\r\n`;
}

// ------------------------------------------------------------------------------ periods

export const REPORT_PERIODS = [
  'YESTERDAY',
  'LAST_7_DAYS',
  'LAST_30_DAYS',
  'MONTH_TO_DATE',
  'LAST_MONTH',
  'LAST_QUARTER',
  'YEAR_TO_DATE',
] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

/** Resolves a relative period against `today` (YYYY-MM-DD, in the organization's time zone). */
export function resolvePeriod(period: ReportPeriod, today: string): { from: string; to: string } {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const t = utc(y, m - 1, d);
  const back = (n: number) => iso(utc(y, m - 1, d - n));
  switch (period) {
    case 'YESTERDAY':
      return { from: back(1), to: back(1) };
    case 'LAST_7_DAYS':
      return { from: back(7), to: back(1) };
    case 'LAST_30_DAYS':
      return { from: back(30), to: back(1) };
    case 'MONTH_TO_DATE':
      return { from: iso(utc(y, m - 1, 1)), to: iso(t) };
    case 'LAST_MONTH':
      return { from: iso(utc(y, m - 2, 1)), to: iso(utc(y, m - 1, 0)) };
    case 'LAST_QUARTER': {
      const q = Math.floor((m - 1) / 3);
      return { from: iso(utc(y, (q - 1) * 3, 1)), to: iso(utc(y, q * 3, 0)) };
    }
    case 'YEAR_TO_DATE':
      return { from: iso(utc(y, 0, 1)), to: iso(t) };
  }
}

// ------------------------------------------------------------------------------ schedules

export type ScheduleFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY';

export interface ScheduleRule {
  frequency: ScheduleFrequency;
  /** 1 = Monday … 7 = Sunday (weekly). */
  weekday?: number | null;
  /** 1–28 (monthly). */
  dayOfMonth?: number | null;
  /** 0–23, local time. */
  hour: number;
}

/**
 * The next local date and hour strictly after `afterLocal` (`YYYY-MM-DDTHH`, the organization's
 * local time) that matches the rule. The caller converts local time to UTC.
 */
export function nextScheduleLocal(rule: ScheduleRule, afterLocal: string): string {
  const [datePart = '', hourPart = '0'] = afterLocal.split('T');
  const [y, m, d] = datePart.split('-').map(Number) as [number, number, number];
  const afterHour = Number(hourPart);
  for (let i = 0; i < 400; i++) {
    const day = utc(y, m - 1, d + i);
    if (i === 0 && rule.hour <= afterHour) continue;
    const weekday = ((day.getUTCDay() + 6) % 7) + 1;
    const ok =
      rule.frequency === 'DAILY' ||
      (rule.frequency === 'WEEKLY' && weekday === (rule.weekday ?? 1)) ||
      (rule.frequency === 'MONTHLY' && day.getUTCDate() === (rule.dayOfMonth ?? 1));
    if (ok) return `${iso(day)}T${String(rule.hour).padStart(2, '0')}`;
  }
  throw new RangeError('No matching schedule date');
}

// ------------------------------------------------------------------------------ privacy

/**
 * Hides the aggregate values of groups smaller than `minGroup`, for breakdowns that could
 * identify people (gender, pay). Needs a `count` aggregate: a group without one counts as 0 and is
 * hidden. The group label stays; its values become null.
 */
export function suppressSmallGroups(
  result: ReportResult,
  minGroup: number,
): ReportResult & { suppressed: number } {
  if (!result.grouped) return { ...result, suppressed: 0 };
  let suppressed = 0;
  const rows = result.rows.map((r) => {
    const n = typeof r.count === 'number' ? r.count : 0;
    if (n >= minGroup) return r;
    suppressed += 1;
    return Object.fromEntries<ReportCell>(
      Object.entries(r).map(([k, v]) => [k, isAggregateKey(k) ? null : v]),
    );
  });
  return { ...result, rows, suppressed };
}

const isAggregateKey = (k: string) =>
  k === 'count' || AGGREGATE_FNS.some((fn) => k.startsWith(`${fn}_`));
