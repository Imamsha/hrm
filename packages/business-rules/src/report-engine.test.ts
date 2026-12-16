import { describe, expect, it } from 'vitest';
import {
  bucketDate,
  nextScheduleLocal,
  type ReportDefinition,
  ReportDefinitionError,
  type ReportField,
  type ReportRow,
  resolvePeriod,
  runReport,
  suppressSmallGroups,
  toCsv,
} from './report-engine.js';

const fields: ReportField[] = [
  { key: 'name', label: 'Name', type: 'text' },
  { key: 'dept', label: 'Department', type: 'text' },
  { key: 'type', label: 'Type', type: 'enum', options: ['FULL_TIME', 'CONTRACT'] },
  { key: 'joined', label: 'Joined', type: 'date' },
  { key: 'months', label: 'Tenure (months)', type: 'number' },
  { key: 'gross', label: 'Gross', type: 'decimal' },
];

const rows: ReportRow[] = [
  {
    name: 'Asha',
    dept: 'Eng',
    type: 'FULL_TIME',
    joined: '2026-01-10',
    months: 11,
    gross: '100000.10',
  },
  {
    name: 'Ravi',
    dept: 'Eng',
    type: 'CONTRACT',
    joined: '2026-02-03',
    months: 10,
    gross: '50000.20',
  },
  {
    name: 'Meera',
    dept: 'Sales',
    type: 'FULL_TIME',
    joined: '2026-04-20',
    months: 7,
    gross: '0.10',
  },
  { name: 'Kiran', dept: null, type: 'FULL_TIME', joined: '2025-12-31', months: 12, gross: null },
];

const def = (over: Partial<ReportDefinition>): ReportDefinition => ({
  columns: [],
  filters: [],
  groupBy: [],
  aggregates: [],
  sort: [],
  ...over,
});

describe('runReport', () => {
  it('returns selected columns of filtered rows, sorted', () => {
    const r = runReport(
      fields,
      rows,
      def({
        columns: ['name', 'months'],
        filters: [{ field: 'joined', op: 'between', value: ['2026-01-01', '2026-12-31'] }],
        sort: [{ key: 'months', dir: 'asc' }],
      }),
    );
    expect(r.rows).toEqual([
      { name: 'Meera', months: 7 },
      { name: 'Ravi', months: 10 },
      { name: 'Asha', months: 11 },
    ]);
    expect(r.columns.map((c) => c.label)).toEqual(['Name', 'Tenure (months)']);
    expect(r).toMatchObject({ totalRows: 3, truncated: false, grouped: false });
  });

  it('supports every filter operator', () => {
    const names = (f: ReportDefinition['filters']) =>
      runReport(fields, rows, def({ columns: ['name'], filters: f })).rows.map((r) => r.name);
    expect(names([{ field: 'dept', op: 'eq', value: 'eng' }])).toEqual(['Asha', 'Ravi']);
    expect(names([{ field: 'dept', op: 'neq', value: 'Eng' }])).toEqual(['Meera', 'Kiran']);
    expect(names([{ field: 'type', op: 'in', value: ['CONTRACT'] }])).toEqual(['Ravi']);
    expect(names([{ field: 'name', op: 'contains', value: 'IR' }])).toEqual(['Kiran']);
    expect(names([{ field: 'gross', op: 'gt', value: '50000.10' }])).toEqual(['Asha', 'Ravi']);
    expect(names([{ field: 'months', op: 'lte', value: 10 }])).toEqual(['Ravi', 'Meera']);
    expect(names([{ field: 'dept', op: 'empty' }])).toEqual(['Kiran']);
    expect(names([{ field: 'gross', op: 'notEmpty' }])).toHaveLength(3);
  });

  it('groups with date buckets and aggregates decimals exactly', () => {
    const r = runReport(
      fields,
      rows,
      def({
        groupBy: [{ field: 'joined', bucket: 'quarter' }],
        aggregates: [
          { fn: 'count' },
          { fn: 'sum', field: 'gross' },
          { fn: 'avg', field: 'months' },
          { fn: 'countDistinct', field: 'dept' },
        ],
        sort: [{ key: 'joined__quarter', dir: 'asc' }],
      }),
    );
    expect(r.columns.map((c) => c.label)).toEqual([
      'Joined (quarter)',
      'Count',
      'Sum of Gross',
      'Average Tenure (months)',
      'Distinct Department',
    ]);
    expect(r.rows).toEqual([
      {
        joined__quarter: '2025-Q4',
        count: 1,
        sum_gross: null,
        avg_months: 12,
        countDistinct_dept: 0,
      },
      {
        joined__quarter: '2026-Q1',
        count: 2,
        sum_gross: '150000.30',
        avg_months: 10.5,
        countDistinct_dept: 1,
      },
      {
        joined__quarter: '2026-Q2',
        count: 1,
        sum_gross: '0.10',
        avg_months: 7,
        countDistinct_dept: 1,
      },
    ]);
  });

  it('averages decimals with Decimal, not floating point', () => {
    const r = runReport(
      fields,
      [{ gross: '0.10' }, { gross: '0.20' }, { gross: '0.40' }],
      def({ groupBy: [{ field: 'dept' }], aggregates: [{ fn: 'avg', field: 'gross' }] }),
    );
    expect(r.rows[0]?.avg_gross).toBe('0.23');
  });

  it('applies the limit and reports truncation', () => {
    const r = runReport(fields, rows, def({ columns: ['name'], limit: 2 }));
    expect(r).toMatchObject({ totalRows: 4, truncated: true });
    expect(r.rows).toHaveLength(2);
  });

  it('rejects unknown fields and invalid combinations with a path', () => {
    const bad = (d: Partial<ReportDefinition>) => () => runReport(fields, rows, def(d));
    expect(bad({ columns: ['salary'] })).toThrow(ReportDefinitionError);
    expect(bad({ columns: ['salary'] })).toThrow('Unknown field "salary"');
    expect(bad({ columns: ['name'], filters: [{ field: 'name', op: 'gt', value: 'a' }] })).toThrow(
      /number or date/,
    );
    expect(bad({ groupBy: [{ field: 'dept' }], aggregates: [] })).toThrow(/at least one total/);
    expect(
      bad({ groupBy: [{ field: 'dept' }], aggregates: [{ fn: 'sum', field: 'name' }] }),
    ).toThrow(/number field/);
    expect(
      bad({ groupBy: [{ field: 'dept', bucket: 'month' }], aggregates: [{ fn: 'count' }] }),
    ).toThrow(/Only dates/);
    expect(bad({ columns: ['name'], sort: [{ key: 'gross', dir: 'asc' }] })).toThrow(/sort/);
    try {
      runReport(
        fields,
        rows,
        def({ columns: ['name'], filters: [{ field: 'dept', op: 'in', value: 'x' }] }),
      );
    } catch (e) {
      expect((e as ReportDefinitionError).path).toBe('filters.0.value');
    }
  });

  it('refuses more source rows than the limit', () => {
    const many = Array.from({ length: 100_001 }, () => ({ name: 'x' }));
    expect(() => runReport(fields, many, def({ columns: ['name'] }))).toThrow(/shorter period/);
  });
});

describe('suppressSmallGroups', () => {
  it('hides values of groups below the minimum, keeping the label', () => {
    const r = runReport(
      fields,
      rows,
      def({
        groupBy: [{ field: 'dept' }],
        aggregates: [{ fn: 'count' }, { fn: 'sum', field: 'gross' }],
      }),
    );
    const s = suppressSmallGroups(r, 2);
    expect(s.suppressed).toBe(2);
    expect(s.rows.find((x) => x.dept === 'Sales')).toEqual({
      dept: 'Sales',
      count: null,
      sum_gross: null,
    });
    expect(s.rows.find((x) => x.dept === 'Eng')).toMatchObject({
      count: 2,
      sum_gross: '150000.30',
    });
  });
});

describe('toCsv', () => {
  it('quotes, guards formulas and starts with a BOM', () => {
    const csv = toCsv(
      [
        { key: 'a', label: 'Name, full', type: 'text' },
        { key: 'b', label: 'Note', type: 'text' },
        { key: 'c', label: 'Amount', type: 'decimal' },
      ],
      [
        { a: 'Asha "A"', b: '=HYPERLINK("x")', c: '-12.50' },
        { a: null, b: '@sum', c: '3' },
      ],
    );
    expect(csv).toBe(
      '﻿"Name, full",Note,Amount\r\n"Asha ""A""","\'=HYPERLINK(""x"")",\'-12.50\r\n,\'@sum,3\r\n',
    );
  });
});

describe('periods and schedules', () => {
  it('resolves relative periods', () => {
    expect(resolvePeriod('YESTERDAY', '2026-03-01')).toEqual({
      from: '2026-02-28',
      to: '2026-02-28',
    });
    expect(resolvePeriod('LAST_7_DAYS', '2026-03-01')).toEqual({
      from: '2026-02-22',
      to: '2026-02-28',
    });
    expect(resolvePeriod('LAST_MONTH', '2026-01-15')).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
    expect(resolvePeriod('MONTH_TO_DATE', '2026-02-10')).toEqual({
      from: '2026-02-01',
      to: '2026-02-10',
    });
    expect(resolvePeriod('LAST_QUARTER', '2026-02-10')).toEqual({
      from: '2025-10-01',
      to: '2025-12-31',
    });
    expect(resolvePeriod('LAST_QUARTER', '2026-08-10')).toEqual({
      from: '2026-04-01',
      to: '2026-06-30',
    });
    expect(resolvePeriod('YEAR_TO_DATE', '2026-08-10')).toEqual({
      from: '2026-01-01',
      to: '2026-08-10',
    });
  });

  it('finds the next local run time', () => {
    expect(nextScheduleLocal({ frequency: 'DAILY', hour: 8 }, '2026-12-14T07')).toBe(
      '2026-12-14T08',
    );
    expect(nextScheduleLocal({ frequency: 'DAILY', hour: 8 }, '2026-12-14T08')).toBe(
      '2026-12-15T08',
    );
    // 2026-12-14 is a Monday.
    expect(nextScheduleLocal({ frequency: 'WEEKLY', weekday: 1, hour: 9 }, '2026-12-14T10')).toBe(
      '2026-12-21T09',
    );
    expect(nextScheduleLocal({ frequency: 'WEEKLY', weekday: 5, hour: 9 }, '2026-12-14T10')).toBe(
      '2026-12-18T09',
    );
    expect(
      nextScheduleLocal({ frequency: 'MONTHLY', dayOfMonth: 1, hour: 6 }, '2026-12-14T10'),
    ).toBe('2027-01-01T06');
  });

  it('buckets dates', () => {
    expect(bucketDate('2026-11-05', 'month')).toBe('2026-11');
    expect(bucketDate('2026-11-05', 'quarter')).toBe('2026-Q4');
    expect(bucketDate('2026-11-05', 'year')).toBe('2026');
  });
});
