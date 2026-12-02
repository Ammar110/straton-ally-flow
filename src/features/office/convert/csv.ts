import type { IWorkbookData, ICellData } from '@univerjs/core';

/** Byte order mark: Excel needs it to read UTF-8 CSV. */
const BOM = String.fromCharCode(0xfeff);

/** RFC 4180 CSV (also accepts ; or tab when the first line clearly uses them). */
export function parseCsv(text: string): string[][] {
  const input = text.startsWith(BOM) ? text.slice(1) : text;
  const firstLine = input.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const delimiter = [',', ';', '\t'].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ',');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const NUMBER = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** One sheet from CSV rows. Numbers become numbers; everything else stays text (never formulas). */
export function csvToWorkbook(rows: string[][], id: string, name: string): IWorkbookData {
  const cellData: Record<number, Record<number, ICellData>> = {};
  let columns = 0;
  rows.forEach((row, r) => {
    columns = Math.max(columns, row.length);
    row.forEach((raw, c) => {
      if (raw === '') return;
      const trimmed = raw.trim();
      (cellData[r] ??= {})[c] = NUMBER.test(trimmed) && trimmed.length < 16
        ? { v: Number(trimmed), t: 2 }
        // Type 4 = "force string": a value like =SUM(...) stays text, it is not run as a formula.
        : { v: raw, t: /^[=+@-]/.test(raw) ? 4 : 1 };
    });
  });
  return {
    id,
    name,
    appVersion: '',
    locale: 'enUS' as IWorkbookData['locale'],
    styles: {},
    sheetOrder: ['sheet-1'],
    sheets: {
      'sheet-1': { id: 'sheet-1', name: name.slice(0, 31) || 'Sheet1', rowCount: Math.max(1000, rows.length + 100), columnCount: Math.max(26, columns + 10), cellData },
    },
  };
}

function escapeCell(value: string): string {
  // Text that a spreadsheet would run as a formula gets a leading apostrophe.
  const text = /^[=+@]/.test(value) || /^-[^\d.]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Shown values of one sheet as CSV, without trailing empty rows and columns. */
export function rowsToCsv(rows: string[][]): string {
  let lastRow = rows.length - 1;
  while (lastRow >= 0 && rows[lastRow].every((cell) => cell === '')) lastRow--;
  const kept = rows.slice(0, lastRow + 1);
  let lastColumn = -1;
  for (const row of kept) for (let c = row.length - 1; c > lastColumn; c--) if (row[c] !== '') { lastColumn = c; break; }
  const body = kept.map((row) => row.slice(0, lastColumn + 1).map((cell) => escapeCell(cell ?? '')).join(',')).join('\r\n');
  return `${BOM}${body}`;
}
