import { describe, expect, it } from 'vitest';
import {
  analyticsQuerySchema,
  rangeDays,
  reportDefinitionSchema,
  reportRunSchema,
  reportScheduleSchema,
  savedReportSchema,
} from './reports.js';

const definition = { columns: ['name'], filters: [], groupBy: [], aggregates: [], sort: [] };

describe('report validation', () => {
  it('fills defaults and rejects oversized definitions', () => {
    expect(reportDefinitionSchema.parse({ columns: ['a'] })).toEqual({
      columns: ['a'],
      filters: [],
      groupBy: [],
      aggregates: [],
      sort: [],
    });
    expect(
      reportDefinitionSchema.safeParse({
        groupBy: [{ field: 'a' }, { field: 'b' }, { field: 'c' }],
      }).success,
    ).toBe(false);
    expect(reportDefinitionSchema.safeParse({ columns: ['1bad'] }).success).toBe(false);
    expect(
      reportDefinitionSchema.safeParse({ filters: [{ field: 'a', op: 'regex', value: 'x' }] })
        .success,
    ).toBe(false);
    expect(reportDefinitionSchema.safeParse({ limit: 10_001 }).success).toBe(false);
  });

  it('checks the run range', () => {
    const ok = reportRunSchema.safeParse({
      dataset: 'employees',
      from: '2026-01-01',
      to: '2026-12-31',
      definition,
    });
    expect(ok.success).toBe(true);
    expect(
      reportRunSchema.safeParse({
        dataset: 'employees',
        from: '2026-02-01',
        to: '2026-01-01',
        definition,
      }).success,
    ).toBe(false);
    expect(
      reportRunSchema.safeParse({
        dataset: 'salaries',
        from: '2026-01-01',
        to: '2026-01-02',
        definition,
      }).success,
    ).toBe(false);
    expect(rangeDays('2026-01-01', '2026-03-31')).toBe(90);
  });

  it('requires a source reference for registers', () => {
    const base = { name: 'Muster roll', dataset: 'attendance', definition };
    const r = savedReportSchema.safeParse({ ...base, kind: 'REGISTER' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['sourceReference']);
    const ok = savedReportSchema.parse({
      ...base,
      kind: 'REGISTER',
      sourceReference: 'Form as notified under the applicable rules',
      titleBlock: { formName: 'Form X', establishment: '' },
    });
    expect(ok.titleBlock).toEqual({ formName: 'Form X' });
    expect(savedReportSchema.parse({ ...base, description: '' }).description).toBeNull();
  });

  it('validates schedules and clears fields of other frequencies', () => {
    const base = {
      hour: 8,
      period: 'LAST_MONTH',
      format: 'XLSX',
      recipientMembershipIds: ['7c1d1f3e-8a40-4a9e-9a47-1b7f0d2f6b11'],
    };
    expect(reportScheduleSchema.safeParse({ ...base, frequency: 'WEEKLY' }).success).toBe(false);
    expect(
      reportScheduleSchema.safeParse({ ...base, frequency: 'MONTHLY', dayOfMonth: 31 }).success,
    ).toBe(false);
    const daily = reportScheduleSchema.parse({ ...base, frequency: 'DAILY', weekday: 3 });
    expect(daily.weekday).toBeNull();
    expect(daily.active).toBe(true);
    expect(
      reportScheduleSchema.safeParse({ ...base, frequency: 'DAILY', recipientMembershipIds: [] })
        .success,
    ).toBe(false);
  });

  it('checks dashboard filters', () => {
    expect(analyticsQuerySchema.safeParse({ from: '2026-01-01', to: '2026-06-30' }).success).toBe(
      true,
    );
    expect(
      analyticsQuerySchema.safeParse({ from: '2026-01-01', to: '2026-06-30', departmentId: 'x' })
        .success,
    ).toBe(false);
  });
});
