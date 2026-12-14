import { describe, expect, it } from 'vitest';
import { attritionPercent, type InsightEmployee, workforceInsights } from './insights.js';

const staff = (n: number, departmentId: string | null, over: Partial<InsightEmployee> = {}) =>
  Array.from({ length: n }, (): InsightEmployee => ({
    departmentId,
    joinedOn: '2025-01-01',
    leftOn: null,
    ...over,
  }));

describe('attritionPercent', () => {
  it('divides leavers by the average headcount', () => {
    expect(attritionPercent(2, 20, 18)).toBe('10.5');
    expect(attritionPercent(0, 0, 0)).toBeNull();
  });
});

describe('workforceInsights', () => {
  const base = {
    from: '2026-01-01',
    to: '2026-06-30',
    departments: [
      { id: 'eng', name: 'Engineering' },
      { id: 'ops', name: 'Operations' },
      { id: 'hr', name: 'People' },
    ],
    applications: [],
    tickets: [],
  };

  it('counts headcount, joiners, leavers and leave across the range', () => {
    const r = workforceInsights({
      ...base,
      employees: [
        ...staff(8, 'eng'),
        ...staff(1, 'eng', { joinedOn: '2026-03-01' }),
        ...staff(1, 'eng', { leftOn: '2026-04-15' }),
      ],
      leave: [
        { departmentId: 'eng', days: '4.5' },
        { departmentId: 'eng', days: '0.5' },
      ],
    });
    expect(r).toMatchObject({
      headcountStart: 9,
      headcountEnd: 9,
      joiners: 1,
      leavers: 1,
      attritionPercent: '11.1',
      leaveDaysPerPerson: '0.5',
    });
    expect(r.byDepartment).toEqual([
      {
        department: 'Engineering',
        hidden: false,
        headcount: 9,
        joiners: 1,
        leavers: 1,
        attritionPercent: '11.1',
        leaveDaysPerPerson: '0.5',
      },
    ]);
  });

  it('merges small departments into Other and hides Other when still too small', () => {
    const merged = workforceInsights({
      ...base,
      employees: [...staff(6, 'eng'), ...staff(3, 'ops'), ...staff(2, 'hr'), ...staff(1, null)],
      leave: [],
    });
    expect(merged.byDepartment.map((g) => [g.department, g.hidden, g.headcount])).toEqual([
      ['Engineering', false, 6],
      ['Other', false, 6],
    ]);
    const hidden = workforceInsights({
      ...base,
      employees: [...staff(6, 'eng'), ...staff(2, 'ops')],
      leave: [{ departmentId: 'ops', days: '3' }],
    });
    expect(hidden.byDepartment[1]).toEqual({
      department: 'Other',
      hidden: true,
      headcount: null,
      joiners: null,
      leavers: null,
      attritionPercent: null,
      leaveDaysPerPerson: null,
    });
  });

  it('summarises hiring and helpdesk without per-person figures', () => {
    const r = workforceInsights({
      ...base,
      employees: [],
      leave: [],
      applications: [
        { stage: 'HIRED' },
        { stage: 'REJECTED' },
        { stage: 'WITHDRAWN' },
        { stage: 'INTERVIEW' },
      ],
      tickets: [{ resolutionHours: 4 }, { resolutionHours: 10 }, { resolutionHours: null }],
    });
    expect(r.hiring).toEqual({
      applications: 4,
      hired: 1,
      rejected: 2,
      inProgress: 1,
      hireRatePercent: '33.3',
    });
    expect(r.helpdesk).toEqual({ opened: 3, resolved: 2, medianResolutionHours: 7 });
    expect(r.attritionPercent).toBeNull();
    expect(r.leaveDaysPerPerson).toBeNull();
  });
});
