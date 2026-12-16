import { strFromU8, unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from '@hrm/shared-types';
import type { AuthPrincipal, ScopedGrant } from '../access/principal.js';
import { DATASETS, canUseDataset } from './datasets.js';
import { excelSerial, exportFileName, renderExport, toXlsx } from './exporters.js';
import { needsSuppression } from './report-runner.service.js';
import { ReportsService, periodLabel } from './reports.service.js';

const columns = [
  { key: 'department', label: 'Department', type: 'text' as const },
  { key: 'joined', label: 'Joined', type: 'date' as const },
  { key: 'gross', label: 'Gross', type: 'decimal' as const },
  { key: 'count', label: 'Count', type: 'number' as const },
];
const rows = [
  { department: 'R&D <core>', joined: '2026-03-01', gross: '150000.30', count: 3 },
  { department: '=cmd|calc', joined: null, gross: null, count: 1 },
];

const principal = (grants: [string, ScopedGrant[]][]): AuthPrincipal => ({
  userId: '00000000-0000-7000-8000-000000000001',
  sessionId: 's',
  organizationId: '00000000-0000-7000-8000-000000000002',
  membershipId: '00000000-0000-7000-8000-000000000003',
  grants: new Map(grants) as AuthPrincipal['grants'],
});
const ORG: ScopedGrant[] = [{ scopeType: 'ORGANIZATION', scopeId: null }];
const DEPT: ScopedGrant[] = [{ scopeType: 'DEPARTMENT', scopeId: 'd1', coveredIds: ['d1'] }];

describe('report exports', () => {
  it('writes a valid xlsx with typed cells, frozen header and escaped text', () => {
    const files = unzipSync(toXlsx('Pay: Q1 [draft]', columns, rows));
    expect(Object.keys(files).sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
    ]);
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml'] ?? new Uint8Array());
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toContain('R&amp;D &lt;core&gt;');
    expect(sheet).toContain(`<c r="B2" s="2"><v>${String(excelSerial('2026-03-01'))}</v></c>`);
    expect(sheet).toContain('<c r="C2" s="3"><v>150000.30</v></c>');
    expect(sheet).toContain('<c r="D3"><v>1</v></c>');
    // Strings are never formulas in xlsx (inline strings).
    expect(sheet).not.toContain('<f>');
    expect(strFromU8(files['xl/workbook.xml'] ?? new Uint8Array())).toContain(
      'name="Pay  Q1  draft"',
    );
  });

  it('computes Excel serial dates', () => {
    expect(excelSerial('1900-03-01')).toBe(61);
    expect(excelSerial('2026-01-01')).toBe(46023);
  });

  it('renders a multi-page PDF and a guarded CSV', async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ ...rows[0], count: i }));
    const pdf = await renderExport(
      'PDF',
      {
        title: 'Muster roll',
        period: '1 Jan 2026 – 31 Jan 2026',
        criteria: ['Grouped by: Department'],
        generatedBy: 'A. Admin',
        generatedAt: '2026-02-01 10:00 UTC',
        sourceReference: 'Form as notified (source)',
        titleBlock: { formName: 'Form X', establishment: 'Acme Ltd' },
      },
      columns,
      many,
    );
    expect(pdf.contentType).toBe('application/pdf');
    const doc = await PDFDocument.load(pdf.body);
    expect(doc.getPageCount()).toBeGreaterThan(2);

    const csv = await renderExport(
      'CSV',
      { title: 't', period: '', criteria: [], generatedBy: '', generatedAt: '' },
      columns,
      rows,
    );
    const text = new TextDecoder().decode(csv.body);
    expect(text).toContain("'=cmd|calc");
    expect([...csv.body.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('names files safely', () => {
    expect(exportFileName('Head/count: "Q1"', '2026-03-31', 'xlsx')).toBe(
      'Head count Q1 2026-03-31.xlsx',
    );
    expect(periodLabel('2026-01-01', '2026-01-31')).toBe('1 Jan 2026 – 31 Jan 2026');
  });
});

describe('report access and privacy rules', () => {
  it('accepts scoped grants only for scoped datasets', () => {
    const scoped = principal([
      [PERMISSIONS.EMPLOYEES_EMPLOYEE_READ, DEPT],
      [PERMISSIONS.PAYROLL_RUN_READ, DEPT],
    ]);
    expect(canUseDataset(scoped, DATASETS.employees)).toBe(true);
    expect(canUseDataset(scoped, DATASETS.payroll)).toBe(false);
    expect(canUseDataset(principal([[PERMISSIONS.PAYROLL_RUN_READ, ORG]]), DATASETS.payroll)).toBe(
      true,
    );
  });

  it('offers gender and date of birth only with personal-data access', () => {
    const keys = (p: AuthPrincipal) => DATASETS.employees.fields(p).map((f) => f.key);
    expect(keys(principal([[PERMISSIONS.EMPLOYEES_EMPLOYEE_READ, ORG]]))).not.toContain('gender');
    expect(
      keys(
        principal([
          [PERMISSIONS.EMPLOYEES_EMPLOYEE_READ, ORG],
          [PERMISSIONS.EMPLOYEES_PERSONAL_READ, ORG],
        ]),
      ),
    ).toContain('gender');
    expect(
      DATASETS.employees.requiredPermissions({
        columns: [],
        filters: [],
        groupBy: [{ field: 'gender' }],
        aggregates: [{ fn: 'count' }],
        sort: [],
      }),
    ).toContain(PERMISSIONS.EMPLOYEES_PERSONAL_READ);
  });

  it('suppresses gender and pay breakdowns only', () => {
    const base = { columns: [], filters: [], sort: [] };
    expect(
      needsSuppression({ ...base, groupBy: [{ field: 'gender' }], aggregates: [{ fn: 'count' }] }),
    ).toBe(true);
    expect(
      needsSuppression({
        ...base,
        groupBy: [{ field: 'department' }],
        aggregates: [{ fn: 'avg', field: 'netPay' }],
      }),
    ).toBe(true);
    expect(
      needsSuppression({
        ...base,
        groupBy: [{ field: 'department' }],
        aggregates: [{ fn: 'count' }],
      }),
    ).toBe(false);
  });
});

describe('schedule timing', () => {
  it('computes the next run in the organization time zone', () => {
    // 2026-12-14 10:30 IST = 05:00 UTC; daily at 09:00 IST → tomorrow 03:30 UTC.
    const daily = ReportsService.nextRun(
      { frequency: 'DAILY', weekday: null, dayOfMonth: null, hour: 9 },
      'Asia/Kolkata',
      new Date('2026-12-14T05:00:00Z'),
    );
    expect(daily.toISOString()).toBe('2026-12-15T03:30:00.000Z');
    // Later the same day.
    expect(
      ReportsService.nextRun(
        { frequency: 'DAILY', weekday: null, dayOfMonth: null, hour: 18 },
        'Asia/Kolkata',
        new Date('2026-12-14T05:00:00Z'),
      ).toISOString(),
    ).toBe('2026-12-14T12:30:00.000Z');
    // Monthly on the 1st at 06:00 in New York (EST, UTC−5).
    expect(
      ReportsService.nextRun(
        { frequency: 'MONTHLY', weekday: null, dayOfMonth: 1, hour: 6 },
        'America/New_York',
        new Date('2026-12-14T05:00:00Z'),
      ).toISOString(),
    ).toBe('2027-01-01T11:00:00.000Z');
  });
});
