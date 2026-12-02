import { describe, expect, it } from 'vitest';
import type { IWorkbookData } from '@univerjs/core';
import { csvToWorkbook, parseCsv, rowsToCsv } from '@/features/office/convert/csv';
import { parseA1, parseRange, workbookToXlsx, xlsxToWorkbook } from '@/features/office/convert/xlsx';
import { documentToHtml, printableDocument, worksheetToHtml } from '@/features/office/convert/print';
import { blockedWhenReadOnly, changesFile, MUTATION } from '@/features/office/univer/events';
import { fileName, titleFromFileName } from '@/features/office/lib';

const BOM = '﻿';

/** jsdom's Blob has no arrayBuffer(); FileReader works. */
const bytes = (blob: Blob) => new Promise<ArrayBuffer>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as ArrayBuffer);
  reader.onerror = () => reject(reader.error);
  reader.readAsArrayBuffer(blob);
});

describe('CSV', () => {
  it('reads quotes, escaped quotes, line breaks inside fields and CRLF', () => {
    expect(parseCsv(`${BOM}name,note\r\n"Smith, Jo","said ""hi""\nthen left"\r\n`)).toEqual([
      ['name', 'note'],
      ['Smith, Jo', 'said "hi"\nthen left'],
    ]);
  });

  it('picks semicolons or tabs when the first line uses them', () => {
    expect(parseCsv('a;b;c\n1;2;3')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('turns numbers into numbers and never runs imported text as a formula', () => {
    const book = csvToWorkbook([['Item', '12.5', '=HYPERLINK("http://x")', '-3', '@cmd']], 'id1', 'Costs');
    const row = book.sheets['sheet-1'].cellData![0]!;
    expect(row[0]).toEqual({ v: 'Item', t: 1 });
    expect(row[1]).toEqual({ v: 12.5, t: 2 });
    expect(row[2]).toEqual({ v: '=HYPERLINK("http://x")', t: 4 });
    expect(row[3]).toEqual({ v: -3, t: 2 });
    expect(row[4]).toEqual({ v: '@cmd', t: 4 });
    expect(book.sheets['sheet-1'].name).toBe('Costs');
  });

  it('writes a BOM, drops empty edges and defuses formula-like text', () => {
    const csv = rowsToCsv([
      ['a', '=1+1', '', ''],
      ['-5', '-x', 'has,comma', ''],
      ['', '', '', ''],
    ]);
    expect(csv).toBe(`${BOM}a,'=1+1,\r\n-5,'-x,"has,comma"`);
  });

  it('round-trips through parse', () => {
    const rows = [['x', 'quote " inside'], ['line\nbreak', '7']];
    expect(parseCsv(rowsToCsv(rows))).toEqual(rows);
  });
});

describe('A1 references', () => {
  it('parses cells and ranges', () => {
    expect(parseA1('C7')).toEqual({ row: 6, column: 2 });
    expect(parseA1('$AA$10')).toEqual({ row: 9, column: 26 });
    expect(parseRange('B2:D4')).toMatchObject({ startRow: 1, startColumn: 1, endRow: 3, endColumn: 3 });
  });
});

describe('xlsx', () => {
  const snapshot = (): IWorkbookData => ({
    id: 'w1',
    name: 'Budget',
    appVersion: '',
    locale: 'enUS' as IWorkbookData['locale'],
    styles: { bold: { bl: 1 } },
    sheetOrder: ['s1', 's2'],
    sheets: {
      s1: {
        id: 's1',
        name: 'Costs',
        rowCount: 100,
        columnCount: 20,
        cellData: {
          0: { 0: { v: 'Item', t: 1, s: 'bold' }, 1: { v: 'Cost', t: 1 }, 2: { v: 'Merged', t: 1 } },
          1: { 0: { v: 'Laptop', t: 1 }, 1: { v: 900, t: 2 } },
          2: { 0: { v: 'Desk', t: 1 }, 1: { v: 250, t: 2 } },
          3: { 1: { f: '=SUM(B2:B3)', v: 1150, t: 2 } },
        },
        mergeData: [{ startRow: 0, endRow: 0, startColumn: 2, endColumn: 3 }],
        columnData: { 0: { w: 180 } },
        freeze: { xSplit: 0, ySplit: 1, startRow: 1, startColumn: -1 },
      },
      s2: { id: 's2', name: 'Notes', rowCount: 100, columnCount: 20, cellData: { 0: { 0: { v: 'hello', t: 1 } } } },
    },
  } as unknown as IWorkbookData);

  it('keeps sheets, values, formulas, styles, merges, widths and freeze through a round trip', async () => {
    const blob = await workbookToXlsx(snapshot());
    const back = await xlsxToWorkbook(await bytes(blob), 'w2', 'Budget');

    expect(back.sheetOrder).toHaveLength(2);
    const [first, second] = back.sheetOrder.map((id) => back.sheets[id]!);
    expect(first.name).toBe('Costs');
    expect(second.name).toBe('Notes');

    const cells = first.cellData!;
    expect(cells[0]![0]!.v).toBe('Item');
    expect(cells[1]![1]!.v).toBe(900);
    expect(cells[3]![1]!.f).toBe('=SUM(B2:B3)');
    expect(cells[3]![1]!.v).toBe(1150);

    const style = cells[0]![0]!.s;
    const resolved = (typeof style === 'string' ? back.styles[style] : style) as { bl?: number } | null | undefined;
    expect(resolved?.bl).toBe(1);

    expect(first.mergeData).toEqual([expect.objectContaining({ startRow: 0, endRow: 0, startColumn: 2, endColumn: 3 })]);
    expect(first.columnData?.[0]?.w).toBeGreaterThan(150);
    expect(first.freeze?.ySplit).toBe(1);
    expect(second.cellData![0]![0]!.v).toBe('hello');
  });

  it('uses the formulas Univer keeps outside the cells for copied blocks', async () => {
    const data = snapshot();
    // A copied formula block: Univer leaves only an id in the cell and gives the text separately.
    (data.sheets.s1.cellData![4] ??= {})[1] = { si: 'abc', v: 2300, t: 2 } as never;
    const blob = await workbookToXlsx(data, { s1: [[], [], [], [], ['', '=B4*2']] });
    const back = await xlsxToWorkbook(await bytes(blob), 'w3', 'Budget');
    const sheet = back.sheets[back.sheetOrder[0]]!;
    expect(sheet.cellData![4]![1]!.f).toBe('=B4*2');
  });
});

describe('print', () => {
  it('escapes document text and keeps paragraphs and bold runs', () => {
    const html = documentToHtml({
      body: {
        dataStream: 'Plan <b>\rSecond\r\n',
        textRuns: [{ st: 0, ed: 4, ts: { bl: 1 } }],
        paragraphs: [{ startIndex: 9 }, { startIndex: 16 }],
      },
    } as never);
    expect(html).toContain('<span style="font-weight:700">Plan</span>');
    expect(html).toContain('&lt;b&gt;');
    expect(html).not.toContain('<b>');
    expect(html).toContain('Second');
  });

  it('prints sheets as a table with merges and shown values', () => {
    const data = snapshot();
    const html = worksheetToHtml(data, data.sheets.s1, [['Item', 'Cost', 'Merged', ''], ['Laptop', '$900.00']]);
    expect(html).toContain('<td style="font-weight:700">Item</td>');
    expect(html).toContain('colspan="2"');
    expect(html).toContain('$900.00');
  });

  it('wraps a page with an escaped title', () => {
    const page = printableDocument('A <script> title', '<p>x</p>', 'doc');
    expect(page).toContain('<title>A &lt;script&gt; title</title>');
    expect(page).not.toContain('<script>');
  });

  function snapshot(): IWorkbookData {
    return {
      id: 'w', name: 'W', appVersion: '', locale: 'enUS' as IWorkbookData['locale'],
      styles: { b: { bl: 1 } },
      sheetOrder: ['s1'],
      sheets: {
        s1: {
          id: 's1', name: 'S', rowCount: 10, columnCount: 5,
          cellData: { 0: { 0: { v: 'Item', s: 'b' }, 1: { v: 'Cost' }, 2: { v: 'Merged' } }, 1: { 0: { v: 'Laptop' }, 1: { v: 900, t: 2 } } },
          mergeData: [{ startRow: 0, endRow: 0, startColumn: 2, endColumn: 3 }],
        },
      },
    } as unknown as IWorkbookData;
  }
});

describe('Univer change filter', () => {
  const unit = 'doc-1';

  it('counts mutations on the file only', () => {
    expect(changesFile({ id: 'sheet.mutation.set-range-values', type: MUTATION, params: { unitId: unit } }, unit)).toBe(true);
    expect(changesFile({ id: 'doc.mutation.rich-text-editing', type: MUTATION, params: { unitId: '__INTERNAL_EDITOR__DOCS_NORMAL' } }, unit)).toBe(false);
    expect(changesFile({ id: 'formula.mutation.set-formula-calculation-notification', type: MUTATION, params: {} }, unit)).toBe(false);
    expect(changesFile({ id: 'sheet.operation.set-selections', type: 1, params: { unitId: unit } }, unit)).toBe(false);
  });

  it('blocks opening the cell editor and changes when read-only, not closing it', () => {
    expect(blockedWhenReadOnly({ id: 'sheet.operation.set-cell-edit-visible', type: 1, params: { visible: true } }, unit)).toBe(true);
    expect(blockedWhenReadOnly({ id: 'sheet.operation.set-cell-edit-visible', type: 1, params: { visible: false } }, unit)).toBe(false);
    expect(blockedWhenReadOnly({ id: 'sheet.mutation.set-range-values', type: MUTATION, params: { unitId: unit } }, unit)).toBe(true);
    expect(blockedWhenReadOnly({ id: 'sheet.operation.set-selections', type: 1, params: { unitId: unit } }, unit)).toBe(false);
  });
});

describe('file names', () => {
  it('makes safe download names and titles from files', () => {
    expect(fileName('Q1: plan/draft?', 'xlsx')).not.toMatch(/[:/?]/);
    expect(fileName('Q1: plan/draft?', 'xlsx').endsWith('.xlsx')).toBe(true);
    expect(titleFromFileName('Team costs.xlsx')).toBe('Team costs');
  });
});
