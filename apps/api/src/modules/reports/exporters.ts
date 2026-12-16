import { type ReportResultColumn, type ReportRow, toCsv } from '@hrm/business-rules';
import type { RegisterTitleBlock, ReportFormat } from '@hrm/shared-types';
import { strToU8, zipSync } from 'fflate';
import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from 'pdf-lib';
import { winAnsi } from '../documents/pdf.service.js';

/**
 * Report outputs (ADR-022): CSV (engine), a minimal typed .xlsx (zipped with fflate) and an A4
 * landscape PDF table (pdf-lib). Layout only; every value comes from the report result.
 */

export interface ExportMeta {
  title: string;
  /** e.g. "1 Jan 2026 – 31 Mar 2026" */
  period: string;
  /** One-line summary of filters and grouping. */
  criteria: string[];
  generatedBy: string;
  generatedAt: string;
  sourceReference?: string | null;
  titleBlock?: RegisterTitleBlock | null;
}

export interface ExportFile {
  body: Uint8Array;
  contentType: string;
  extension: string;
}

export const CONTENT_TYPES: Record<ReportFormat, { type: string; ext: string }> = {
  CSV: { type: 'text/csv; charset=utf-8', ext: 'csv' },
  XLSX: { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' },
  PDF: { type: 'application/pdf', ext: 'pdf' },
};

export async function renderExport(
  format: ReportFormat,
  meta: ExportMeta,
  columns: readonly ReportResultColumn[],
  rows: readonly ReportRow[],
): Promise<ExportFile> {
  const { type, ext } = CONTENT_TYPES[format];
  const body =
    format === 'CSV'
      ? strToU8(toCsv(columns, rows))
      : format === 'XLSX'
        ? toXlsx(meta.title, columns, rows)
        : await toPdf(meta, columns, rows);
  return { body, contentType: type, extension: ext };
}

/** File-system-safe name: "Headcount by department 2026-03-31.xlsx". */
export function exportFileName(title: string, to: string, ext: string): string {
  const base = stripControls(title, ' ')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${(base || 'Report').slice(0, 100)} ${to}.${ext}`;
}

/** Replaces C0 control characters (not allowed in XML 1.0 or file names), keeping tab and newlines. */
function stripControls(s: string, by = ''): string {
  let out = '';
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    out += c < 32 && c !== 9 && c !== 10 && c !== 13 ? by : ch;
  }
  return out;
}

// ------------------------------------------------------------------------------ xlsx

const xml = (s: string) =>
  stripControls(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c,
  );

function colName(i: number): string {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Excel serial day number of a `YYYY-MM-DD` date (1900 date system). */
export function excelSerial(date: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000);
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
</styleSheet>`;

export function toXlsx(
  title: string,
  columns: readonly ReportResultColumn[],
  rows: readonly ReportRow[],
): Uint8Array {
  const sheetName = xml(
    title
      .replace(/[[\]:*?/\\]/g, ' ')
      .trim()
      .slice(0, 31) || 'Report',
  );
  const widths = columns.map((c) =>
    Math.min(
      60,
      Math.max(
        10,
        c.label.length + 2,
        ...rows.slice(0, 200).map((r) => String(r[c.key] ?? '').length + 2),
      ),
    ),
  );
  const inline = (ref: string, v: string, style = 0) =>
    `<c r="${ref}" t="inlineStr"${style ? ` s="${String(style)}"` : ''}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  const lines: string[] = [];
  lines.push(
    `<row r="1">${columns.map((c, i) => inline(`${colName(i)}1`, c.label, 1)).join('')}</row>`,
  );
  rows.forEach((r, ri) => {
    const n = ri + 2;
    const cells = columns.map((c, ci) => {
      const ref = `${colName(ci)}${String(n)}`;
      const v = r[c.key] ?? null;
      if (v === null || v === '') return '';
      if ((c.type === 'number' || c.type === 'decimal') && /^-?\d+(\.\d+)?$/.test(String(v)))
        return `<c r="${ref}"${c.type === 'decimal' ? ' s="3"' : ''}><v>${String(v)}</v></c>`;
      if (c.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(String(v)))
        return `<c r="${ref}" s="2"><v>${String(excelSerial(String(v)))}</v></c>`;
      return inline(ref, String(v));
    });
    lines.push(`<row r="${String(n)}">${cells.join('')}</row>`);
  });
  const last = `${colName(Math.max(columns.length - 1, 0))}${String(rows.length + 1)}`;
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${widths.map((w, i) => `<col min="${String(i + 1)}" max="${String(i + 1)}" width="${String(w)}" customWidth="1"/>`).join('')}</cols>
<sheetData>${lines.join('')}</sheetData>
${columns.length ? `<autoFilter ref="A1:${last}"/>` : ''}
</worksheet>`;
  return zipSync(
    {
      '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`),
      '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`),
      'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets>
${columns.length ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${sheetName.replace(/'/g, "''")}'!$A$1:$${colName(columns.length - 1)}$${String(rows.length + 1)}</definedName></definedNames>` : ''}
</workbook>`),
      'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`),
      'xl/worksheets/sheet1.xml': strToU8(sheet),
      'xl/styles.xml': strToU8(STYLES),
    },
    { level: 6 },
  );
}

// ------------------------------------------------------------------------------ pdf

const PAGE: [number, number] = [841.89, 595.28];
const M = 36;
const INK = rgb(0.1, 0.1, 0.12);
const MUTED = rgb(0.42, 0.44, 0.48);
const RULE = rgb(0.85, 0.86, 0.88);
const SIZE = 8;
const ROW_H = 13;

function fit(font: PDFFont, text: string, width: number, size: number): string {
  const t = winAnsi(text).replace(/\n/g, ' ');
  if (font.widthOfTextAtSize(t, size) <= width) return t;
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (font.widthOfTextAtSize(`${t.slice(0, mid)}…`, size) <= width) lo = mid;
    else hi = mid - 1;
  }
  return `${t.slice(0, lo)}…`;
}

function wrap(font: PDFFont, text: string, width: number, size: number): string[] {
  const out: string[] = [];
  for (const para of winAnsi(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width || !line) line = next;
      else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

export async function toPdf(
  meta: ExportMeta,
  columns: readonly ReportResultColumn[],
  rows: readonly ReportRow[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(winAnsi(meta.title));
  doc.setCreator('HRM Platform');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const usable = PAGE[0] - 2 * M;

  // Column widths: proportional to typical content, at least 40pt each.
  const want = columns.map(
    (c) =>
      Math.max(
        font.widthOfTextAtSize(winAnsi(c.label), SIZE),
        ...rows
          .slice(0, 300)
          .map((r) => font.widthOfTextAtSize(winAnsi(String(r[c.key] ?? '')), SIZE)),
      ) + 8,
  );
  const total = want.reduce((a, b) => a + b, 0) || 1;
  const widths = total <= usable ? want : want.map((w) => Math.max(40, (w / total) * usable));
  const scale =
    widths.reduce((a, b) => a + b, 0) > usable ? usable / widths.reduce((a, b) => a + b, 0) : 1;
  const colW = widths.map((w) => w * scale);
  const right = (c: ReportResultColumn) => c.type === 'number' || c.type === 'decimal';

  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;
  const text = (s: string, x: number, yy: number, f: PDFFont, size: number, color = INK) => {
    page.drawText(s, { x, y: yy, size, font: f, color });
  };
  const headerRow = () => {
    let x = M;
    columns.forEach((c, i) => {
      const w = colW[i] ?? 40;
      const label = fit(bold, c.label, w - 6, SIZE);
      const lx = right(c) ? x + w - 3 - bold.widthOfTextAtSize(label, SIZE) : x + 3;
      text(label, lx, y, bold, SIZE);
      x += w;
    });
    page.drawLine({
      start: { x: M, y: y - 4 },
      end: { x: M + usable, y: y - 4 },
      thickness: 0.8,
      color: INK,
    });
    y -= ROW_H + 2;
  };
  const newPage = (first: boolean) => {
    page = doc.addPage(PAGE);
    pages.push(page);
    y = PAGE[1] - M;
    if (first) {
      const block = meta.titleBlock;
      if (block?.formName) {
        text(fit(bold, block.formName, usable, 10), M, y, bold, 10, MUTED);
        y -= 14;
      }
      text(fit(bold, meta.title, usable, 15), M, y, bold, 15);
      y -= 18;
      for (const line of [block?.establishment, block?.address, block?.registrationNumbers].filter(
        (l): l is string => !!l,
      ))
        for (const w of wrap(font, line, usable, 9)) {
          text(w, M, y, font, 9);
          y -= 12;
        }
      text(fit(font, `Period: ${meta.period}`, usable, 9), M, y, font, 9, MUTED);
      y -= 12;
      for (const c of meta.criteria) {
        text(fit(font, c, usable, 9), M, y, font, 9, MUTED);
        y -= 12;
      }
      if (meta.sourceReference)
        for (const w of wrap(font, `Source: ${meta.sourceReference}`, usable, 9)) {
          text(w, M, y, font, 9, MUTED);
          y -= 12;
        }
      if (block?.notes)
        for (const w of wrap(font, block.notes, usable, 9)) {
          text(w, M, y, font, 9, MUTED);
          y -= 12;
        }
      y -= 8;
    } else {
      text(fit(bold, meta.title, usable, 9), M, y, bold, 9, MUTED);
      y -= 20;
    }
    headerRow();
  };

  newPage(true);
  if (!rows.length) text('No rows match.', M, y, font, SIZE, MUTED);
  rows.forEach((r, ri) => {
    if (y < M + 24) newPage(false);
    let x = M;
    columns.forEach((c, i) => {
      const w = colW[i] ?? 40;
      const v = r[c.key];
      const s = fit(font, v === null || v === undefined ? '' : String(v), w - 6, SIZE);
      const lx = right(c) ? x + w - 3 - font.widthOfTextAtSize(s, SIZE) : x + 3;
      text(s, lx, y, font, SIZE);
      x += w;
    });
    if (ri % 2 === 1)
      page.drawLine({
        start: { x: M, y: y - 4 },
        end: { x: M + usable, y: y - 4 },
        thickness: 0.3,
        color: RULE,
      });
    y -= ROW_H;
  });

  const footer = winAnsi(`${meta.title} · generated by ${meta.generatedBy} on ${meta.generatedAt}`);
  pages.forEach((p, i) => {
    const num = `Page ${String(i + 1)} of ${String(pages.length)}`;
    p.drawText(fit(font, footer, usable - 80, 7), { x: M, y: M - 16, size: 7, font, color: MUTED });
    p.drawText(num, {
      x: PAGE[0] - M - font.widthOfTextAtSize(num, 7),
      y: M - 16,
      size: 7,
      font,
      color: MUTED,
    });
  });
  return doc.save();
}
