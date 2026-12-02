/**
 * .xlsx <-> Univer workbook snapshot, with the free ExcelJS library (MIT).
 *
 * Kept: sheets and their order, values, formulas (with their last result), number
 * formats, fonts (family, size, bold, italic, underline, strikethrough, colour),
 * fills, borders, alignment and wrapping, merged cells, column widths, row heights,
 * hidden rows/columns and frozen panes.
 * Not kept: charts, pivot tables, images, comments, conditional formatting, data
 * validation, theme colours (they fall back to black / no fill), rich text inside
 * one cell (the text is kept, its mixed styles are not).
 *
 * ExcelJS is loaded only when someone imports or exports.
 */
import type { CellValue, Workbook as XWorkbook, Worksheet as XWorksheet, Style as XStyle, Borders as XBorders, BorderStyle as XBorderStyle } from 'exceljs';
import type { IWorkbookData, IWorksheetData, ICellData, IStyleData, IBorderData, IRange } from '@univerjs/core';

type Exceljs = typeof import('exceljs');

/** Univer's Nullable<T> includes void, which optional chaining rejects. */
const richStream = (cell: { p?: unknown }): string | undefined => (cell.p as { body?: { dataStream?: string } } | null | undefined)?.body?.dataStream || undefined;
const rgbOf = (c: unknown): string | null => (c as { rgb?: string | null } | null | undefined)?.rgb ?? null;


async function loadExcelJs(): Promise<Exceljs> {
  const mod = await import('exceljs');
  return ((mod as unknown as { default?: Exceljs }).default ?? mod) as Exceljs;
}

// Univer enum values (from @univerjs/core), inlined so this file doesn't pull Univer into the bundle.
const H_ALIGN: Record<string, number> = { left: 1, center: 2, right: 3, justify: 4, distributed: 6 };
const H_ALIGN_BACK: Record<number, 'left' | 'center' | 'right' | 'justify' | 'distributed'> = { 1: 'left', 2: 'center', 3: 'right', 4: 'justify', 5: 'justify', 6: 'distributed' };
const V_ALIGN: Record<string, number> = { top: 1, middle: 2, bottom: 3 };
const V_ALIGN_BACK: Record<number, 'top' | 'middle' | 'bottom'> = { 1: 'top', 2: 'middle', 3: 'bottom' };
const WRAP = 3;
const CELL_STRING = 1;
const CELL_NUMBER = 2;
const CELL_BOOLEAN = 3;
const BORDER: Record<string, number> = {
  thin: 1, hair: 2, dotted: 3, dashed: 4, dashDot: 5, dashDotDot: 6, double: 7,
  medium: 8, mediumDashed: 9, mediumDashDot: 10, mediumDashDotDot: 11, slantDashDot: 12, thick: 13,
};
const BORDER_BACK: Record<number, XBorderStyle> = Object.fromEntries(Object.entries(BORDER).map(([k, v]) => [v, k as XBorderStyle]));

// Column widths: Excel counts characters of the default font, Univer counts pixels.
const pxFromChars = (chars: number) => Math.round(chars * 7 + 5);
const charsFromPx = (px: number) => Math.max(1, Math.round(((px - 5) / 7) * 100) / 100);
// Row heights: Excel uses points.
const pxFromPt = (pt: number) => Math.round((pt * 4) / 3);
const ptFromPx = (px: number) => Math.round(px * 0.75 * 100) / 100;

const MIN_ROWS = 1000;
const MIN_COLUMNS = 26;

function argbToHex(argb: string | undefined): string | undefined {
  if (!argb || !/^[0-9a-f]{6,8}$/i.test(argb)) return undefined;
  return `#${argb.slice(-6).toUpperCase()}`;
}

function hexToArgb(hex: string | null | undefined): string | undefined {
  if (!hex) return undefined;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(hex);
  if (short) return `FF${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toUpperCase();
  const full = /^#([0-9a-f]{6})$/i.exec(hex);
  if (full) return `FF${full[1]}`.toUpperCase();
  const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/i.exec(hex);
  if (rgb) return `FF${[rgb[1], rgb[2], rgb[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  return undefined;
}

/** Excel's date serial number (1900 date system). */
export function excelSerial(date: Date): number {
  return date.getTime() / 86_400_000 + 25_569;
}

/** "A1" -> { row: 0, column: 0 } */
export function parseA1(ref: string): { row: number; column: number } {
  const match = /^\$?([A-Z]+)\$?(\d+)$/i.exec(ref.trim());
  if (!match) throw new Error(`Not a cell reference: ${ref}`);
  let column = 0;
  for (const ch of match[1].toUpperCase()) column = column * 26 + (ch.charCodeAt(0) - 64);
  return { row: Number(match[2]) - 1, column: column - 1 };
}

export function parseRange(ref: string): IRange {
  const [a, b = a] = ref.split(':');
  const start = parseA1(a);
  const end = parseA1(b);
  return { startRow: start.row, startColumn: start.column, endRow: end.row, endColumn: end.column };
}

function styleFromExcel(style: Partial<XStyle> | undefined): IStyleData | null {
  if (!style) return null;
  const out: IStyleData = {};
  const font = style.font;
  if (font) {
    if (font.name) out.ff = font.name;
    if (font.size) out.fs = font.size;
    if (font.bold) out.bl = 1;
    if (font.italic) out.it = 1;
    if (font.underline) out.ul = { s: 1 };
    if (font.strike) out.st = { s: 1 };
    const color = argbToHex(font.color?.argb);
    if (color && color !== '#000000') out.cl = { rgb: color };
  }
  const fill = style.fill;
  if (fill && fill.type === 'pattern' && fill.pattern === 'solid') {
    const color = argbToHex(fill.fgColor?.argb);
    if (color) out.bg = { rgb: color };
  }
  const alignment = style.alignment;
  if (alignment) {
    if (alignment.horizontal && H_ALIGN[alignment.horizontal]) out.ht = H_ALIGN[alignment.horizontal];
    if (alignment.vertical && V_ALIGN[alignment.vertical]) out.vt = V_ALIGN[alignment.vertical];
    if (alignment.wrapText) out.tb = WRAP;
  }
  if (style.numFmt && style.numFmt !== 'General') out.n = { pattern: style.numFmt };
  const borders = style.border;
  if (borders) {
    const bd: IBorderData = {};
    for (const [side, key] of [['top', 't'], ['bottom', 'b'], ['left', 'l'], ['right', 'r']] as const) {
      const b = borders[side];
      if (b?.style && BORDER[b.style]) bd[key] = { s: BORDER[b.style], cl: { rgb: argbToHex(b.color?.argb) ?? '#000000' } };
    }
    if (Object.keys(bd).length) out.bd = bd;
  }
  return Object.keys(out).length ? out : null;
}

function styleToExcel(style: IStyleData | null | undefined): Partial<XStyle> {
  if (!style) return {};
  const out: Partial<XStyle> = {};
  const font: NonNullable<XStyle['font']> = {};
  if (style.ff) font.name = style.ff as string;
  if (style.fs) font.size = style.fs;
  if (style.bl) font.bold = true;
  if (style.it) font.italic = true;
  if (style.ul?.s) font.underline = true;
  if (style.st?.s) font.strike = true;
  const color = hexToArgb(rgbOf(style.cl));
  if (color) font.color = { argb: color };
  if (Object.keys(font).length) out.font = font;
  const bg = hexToArgb(rgbOf(style.bg));
  if (bg) out.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
  const alignment: NonNullable<XStyle['alignment']> = {};
  if (style.ht && H_ALIGN_BACK[style.ht]) alignment.horizontal = H_ALIGN_BACK[style.ht];
  if (style.vt && V_ALIGN_BACK[style.vt]) alignment.vertical = V_ALIGN_BACK[style.vt];
  if (style.tb === WRAP) alignment.wrapText = true;
  if (Object.keys(alignment).length) out.alignment = alignment;
  const pattern = (style.n as { pattern?: string } | null | undefined)?.pattern;
  if (pattern) out.numFmt = pattern;
  if (style.bd) {
    const border: Partial<XBorders> = {};
    for (const [key, side] of [['t', 'top'], ['b', 'bottom'], ['l', 'left'], ['r', 'right']] as const) {
      const b = style.bd[key];
      if (b && BORDER_BACK[b.s]) border[side] = { style: BORDER_BACK[b.s], color: { argb: hexToArgb(rgbOf(b.cl)) ?? 'FF000000' } };
    }
    if (Object.keys(border).length) out.border = border as XBorders;
  }
  return out;
}

function cellFromExcel(value: CellValue): Pick<ICellData, 'v' | 'f' | 't'> | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return { v: value, t: CELL_NUMBER };
  if (typeof value === 'string') return { v: value, t: CELL_STRING };
  if (typeof value === 'boolean') return { v: value ? 1 : 0, t: CELL_BOOLEAN };
  if (value instanceof Date) return { v: excelSerial(value), t: CELL_NUMBER };
  if (typeof value === 'object') {
    if ('formula' in value || 'sharedFormula' in value) {
      const formula = 'formula' in value && value.formula ? value.formula : undefined;
      const result = (value as { result?: unknown }).result;
      const base = cellFromExcel((result ?? null) as CellValue);
      const resultValue = result && typeof result === 'object' && 'error' in (result as object) ? String((result as { error: string }).error) : base?.v;
      return formula ? { f: `=${formula}`, v: resultValue ?? undefined } : (base ?? null);
    }
    if ('richText' in value) return { v: value.richText.map((part) => part.text).join(''), t: CELL_STRING };
    if ('hyperlink' in value) return { v: String((value as { text?: unknown }).text ?? value.hyperlink), t: CELL_STRING };
    if ('error' in value) return { v: String(value.error), t: CELL_STRING };
  }
  return { v: String(value), t: CELL_STRING };
}

/** Reads an .xlsx file into a workbook snapshot. */
export async function xlsxToWorkbook(buffer: ArrayBuffer, id: string, name: string): Promise<IWorkbookData> {
  const ExcelJS = await loadExcelJs();
  const workbook: XWorkbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return excelWorkbookToSnapshot(workbook, id, name);
}

export function excelWorkbookToSnapshot(workbook: XWorkbook, id: string, name: string): IWorkbookData {
  const styles: Record<string, IStyleData> = {};
  const styleIds = new Map<string, string>();
  const styleId = (style: IStyleData | null): string | undefined => {
    if (!style) return undefined;
    const key = JSON.stringify(style);
    let found = styleIds.get(key);
    if (!found) {
      found = `s${styleIds.size + 1}`;
      styleIds.set(key, found);
      styles[found] = style;
    }
    return found;
  };

  const sheets: Record<string, Partial<IWorksheetData>> = {};
  const sheetOrder: string[] = [];
  workbook.worksheets.forEach((ws: XWorksheet, index: number) => {
    const sheetId = `sheet-${index + 1}`;
    const cellData: Record<number, Record<number, ICellData>> = {};
    let maxRow = 0;
    let maxColumn = 0;
    const rowData: Record<number, { h?: number; hd?: number }> = {};
    ws.eachRow({ includeEmpty: true }, (row, rowNumber) => {
      const r = rowNumber - 1;
      if (row.height) rowData[r] = { ...rowData[r], h: pxFromPt(row.height) };
      if (row.hidden) rowData[r] = { ...rowData[r], hd: 1 };
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const c = colNumber - 1;
        const value = cell.isMerged && cell.master !== cell ? null : cellFromExcel(cell.value);
        const s = styleId(styleFromExcel(cell.style));
        if (!value && !s) return;
        (cellData[r] ??= {})[c] = { ...(value ?? {}), ...(s ? { s } : {}) };
        maxRow = Math.max(maxRow, r);
        maxColumn = Math.max(maxColumn, c);
      });
    });
    const columnData: Record<number, { w?: number; hd?: number }> = {};
    (ws.columns ?? []).forEach((column, c) => {
      if (!column) return;
      if (column.width) columnData[c] = { w: pxFromChars(column.width) };
      if (column.hidden) columnData[c] = { ...columnData[c], hd: 1 };
    });
    const merges = ((ws as unknown as { model?: { merges?: string[] } }).model?.merges ?? []).map(parseRange);
    const view = ws.views?.[0] as { state?: string; xSplit?: number; ySplit?: number } | undefined;
    const freeze = view?.state === 'frozen' && (view.xSplit || view.ySplit)
      ? { xSplit: view.xSplit ?? 0, ySplit: view.ySplit ?? 0, startRow: view.ySplit ?? -1, startColumn: view.xSplit ?? -1 }
      : undefined;
    sheets[sheetId] = {
      id: sheetId,
      name: ws.name,
      hidden: ws.state === 'visible' ? 0 : 1,
      rowCount: Math.max(MIN_ROWS, maxRow + 100),
      columnCount: Math.max(MIN_COLUMNS, maxColumn + 10),
      cellData,
      rowData,
      columnData,
      mergeData: merges,
      ...(freeze ? { freeze } : {}),
    };
    sheetOrder.push(sheetId);
  });

  if (sheetOrder.length === 0) {
    sheets['sheet-1'] = { id: 'sheet-1', name: 'Sheet1', rowCount: MIN_ROWS, columnCount: MIN_COLUMNS, cellData: {} };
    sheetOrder.push('sheet-1');
  }

  return { id, name, appVersion: '', locale: 'enUS' as IWorkbookData['locale'], styles, sheetOrder, sheets };
}

/**
 * Writes a workbook snapshot as .xlsx. `formulas` (sheet id -> row -> column -> formula)
 * fills in formulas Univer stores only once for a block of copied cells.
 */
export async function workbookToXlsx(data: IWorkbookData, formulas?: Record<string, string[][]>): Promise<Blob> {
  const ExcelJS = await loadExcelJs();
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Flow';
  const resolveStyle = (s: ICellData['s']): IStyleData | null =>
    !s ? null : typeof s === 'string' ? ((data.styles?.[s] ?? null) as IStyleData | null) : s;

  const usedNames = new Set<string>();
  for (const sheetId of data.sheetOrder ?? Object.keys(data.sheets ?? {})) {
    const sheet = data.sheets?.[sheetId];
    if (!sheet) continue;
    // Excel sheet names: 31 characters, no []:*?/\ and unique.
    let base = (sheet.name || 'Sheet').replace(/[[\]:*?/\\]/g, ' ').slice(0, 31).trim() || 'Sheet';
    let sheetName = base;
    for (let n = 2; usedNames.has(sheetName.toLowerCase()); n++) sheetName = `${base.slice(0, 27)} (${n})`;
    usedNames.add(sheetName.toLowerCase());
    base = sheetName;

    const freeze = sheet.freeze && (sheet.freeze.xSplit > 0 || sheet.freeze.ySplit > 0) ? sheet.freeze : null;
    const ws = workbook.addWorksheet(base, {
      state: sheet.hidden ? 'hidden' : 'visible',
      views: freeze ? [{ state: 'frozen', xSplit: freeze.xSplit, ySplit: freeze.ySplit }] : undefined,
    });

    for (const [c, column] of Object.entries(sheet.columnData ?? {})) {
      const col = ws.getColumn(Number(c) + 1);
      if (column?.w) col.width = charsFromPx(column.w);
      if (column?.hd) col.hidden = true;
    }
    for (const [r, row] of Object.entries(sheet.rowData ?? {})) {
      const xRow = ws.getRow(Number(r) + 1);
      if (row?.h && !row.ah) xRow.height = ptFromPx(row.h);
      if (row?.hd) xRow.hidden = true;
    }

    const sheetFormulas = formulas?.[sheetId];
    for (const [r, row] of Object.entries(sheet.cellData ?? {})) {
      for (const [c, entry] of Object.entries(row ?? {})) {
        const cell = entry as ICellData | undefined;
        if (!cell) continue;
        const target = ws.getCell(Number(r) + 1, Number(c) + 1);
        const formula = cell.f || sheetFormulas?.[Number(r)]?.[Number(c)] || '';
        const rawValue = cell.v ?? (richStream(cell) ? richStream(cell)!.replace(/\r?\n$/, '').replace(/\r/g, '\n') : null);
        let value: CellValue = rawValue as CellValue;
        if (cell.t === CELL_BOOLEAN) value = rawValue === 1 || rawValue === true || rawValue === 'TRUE';
        if (formula) {
          target.value = { formula: formula.replace(/^=/, ''), result: (value ?? undefined) as never } as CellValue;
        } else if (value !== null && value !== undefined && value !== '') {
          target.value = value;
        }
        const style = styleToExcel(resolveStyle(cell.s));
        if (Object.keys(style).length) target.style = style;
      }
    }
    for (const range of sheet.mergeData ?? []) {
      if (range.endRow > range.startRow || range.endColumn > range.startColumn) {
        ws.mergeCells(range.startRow + 1, range.startColumn + 1, range.endRow + 1, range.endColumn + 1);
      }
    }
  }
  if (workbook.worksheets.length === 0) workbook.addWorksheet('Sheet1');
  const buffer = await workbook.xlsx.writeBuffer();
  return new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
