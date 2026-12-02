/**
 * Print / save as PDF without Univer's paid print plugin: the snapshot is turned into
 * plain HTML and printed from a hidden frame, so the browser's own "Save as PDF" works.
 */
import type { IDocumentData, ICellData, IStyleData, ITextStyle, IWorkbookData, IWorksheetData } from '@univerjs/core';

/** Univer's Nullable<T> includes void, which optional chaining rejects. */
const richStream = (cell: { p?: unknown }): string | undefined => (cell.p as { body?: { dataStream?: string } } | null | undefined)?.body?.dataStream || undefined;
const rgbOf = (c: unknown): string | null => (c as { rgb?: string | null } | null | undefined)?.rgb ?? null;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const safeColor = (c: string | null | undefined) => (c && /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i.test(c) ? c : null);
const safeFont = (f: string | null | undefined) => (f ? f.replace(/[^\w\s-]/g, '').slice(0, 60) : null);

const PAGE_CSS = `@page{margin:14mm}*{box-sizing:border-box}body{margin:0;color:#18181b;font:11pt/1.5 Arial,Helvetica,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
h1.doc-title{font-size:9pt;font-weight:400;color:#71717a;margin:0 0 10px}img{max-width:100%}`;

function textStyleCss(ts: ITextStyle | undefined | null): string {
  if (!ts) return '';
  const css: string[] = [];
  if (ts.bl) css.push('font-weight:700');
  if (ts.it) css.push('font-style:italic');
  const deco = [ts.ul?.s ? 'underline' : '', ts.st?.s ? 'line-through' : ''].filter(Boolean).join(' ');
  if (deco) css.push(`text-decoration:${deco}`);
  if (ts.fs) css.push(`font-size:${Math.min(Math.max(ts.fs, 4), 200)}pt`);
  const font = safeFont(ts.ff as string | null | undefined);
  if (font) css.push(`font-family:'${font}',Arial,sans-serif`);
  const color = safeColor(rgbOf(ts.cl));
  if (color) css.push(`color:${color}`);
  const bg = safeColor(rgbOf(ts.bg));
  if (bg) css.push(`background:${bg}`);
  if (ts.va === 3) css.push('vertical-align:super;font-size:smaller');
  if (ts.va === 2) css.push('vertical-align:sub;font-size:smaller');
  return css.join(';');
}

const HEADING_TAG: Record<number, string> = { 2: 'h1', 3: 'h2', 4: 'h1', 5: 'h2', 6: 'h3', 7: 'h4', 8: 'h5' };
const ALIGN: Record<number, string> = { 1: 'left', 2: 'center', 3: 'right', 4: 'justify', 5: 'justify' };

/** A Univer document snapshot as HTML: paragraphs, headings, lists, tables, text styles and images. */
export function documentToHtml(doc: Partial<IDocumentData>): string {
  const body = doc.body;
  if (!body?.dataStream) return '';
  const stream = body.dataStream;
  const runs = [...(body.textRuns ?? [])].sort((a, b) => a.st - b.st);
  const paragraphs = new Map((body.paragraphs ?? []).map((p) => [p.startIndex, p]));
  const blocks = new Map((body.customBlocks ?? []).map((b) => [b.startIndex, b]));
  const drawings = (doc.drawings ?? {}) as Record<string, { source?: string; docTransform?: { size?: { width?: number; height?: number } } }>;
  const lists = new Set<string>();

  const out: string[] = [];
  let line: string[] = [];
  let openList: 'ul' | 'ol' | null = null;
  let run = 0;

  const styleAt = (i: number): ITextStyle | undefined => {
    while (run < runs.length && runs[run].ed <= i) run++;
    const r = runs[run];
    return r && r.st <= i && i < r.ed ? r.ts : undefined;
  };
  const closeList = () => { if (openList) { out.push(`</${openList}>`); openList = null; } };

  let chunk = '';
  let chunkStyle: ITextStyle | undefined;
  const flush = () => {
    if (!chunk) return;
    const css = textStyleCss(chunkStyle);
    line.push(css ? `<span style="${css}">${esc(chunk)}</span>` : esc(chunk));
    chunk = '';
  };

  for (let i = 0; i < stream.length; i++) {
    const ch = stream[i];
    switch (ch) {
      case '\r': {
        flush();
        const p = paragraphs.get(i);
        const ps = p?.paragraphStyle;
        const css: string[] = [];
        if (ps?.horizontalAlign && ALIGN[ps.horizontalAlign]) css.push(`text-align:${ALIGN[ps.horizontalAlign]}`);
        const content = line.join('') || '&nbsp;';
        if (p?.bullet) {
          const ordered = /ORDER|CHECK/i.test(p.bullet.listType ?? '') && !/BULLET/i.test(p.bullet.listType ?? '');
          const tag = ordered ? 'ol' : 'ul';
          if (openList !== tag) { closeList(); out.push(`<${tag}>`); openList = tag; }
          if (p.bullet.listId) lists.add(p.bullet.listId);
          const indent = (p.bullet.nestingLevel ?? 0) * 24;
          out.push(`<li style="${[...css, indent ? `margin-left:${indent}px` : ''].filter(Boolean).join(';')}">${content}</li>`);
        } else {
          closeList();
          const tag = (ps?.namedStyleType && HEADING_TAG[ps.namedStyleType]) || 'p';
          out.push(`<${tag}${css.length ? ` style="${css.join(';')}"` : ''}>${content}</${tag}>`);
        }
        line = [];
        break;
      }
      case '\u001A': flush(); closeList(); out.push('<table>'); break;
      case '\u001B': out.push('<tr>'); break;
      case '\u001C': out.push('<td>'); break;
      case '\u001D': flush(); closeList(); if (line.length) { out.push(`<p>${line.join('')}</p>`); line = []; } out.push('</td>'); break;
      case '\u000E': out.push('</tr>'); break;
      case '\u000F': out.push('</table>'); break;
      case '\f': flush(); closeList(); out.push('<div style="break-after:page"></div>'); break;
      case '\t': chunk += ' '; break;
      case '\v': chunk += ' '; break;
      case '\b': {
        flush();
        const block = blocks.get(i);
        const drawing = block ? drawings[block.blockId] : undefined;
        if (drawing?.source && /^(data:image\/|https:)/.test(drawing.source)) {
          const w = drawing.docTransform?.size?.width;
          line.push(`<img src="${esc(drawing.source)}" alt=""${w ? ` style="width:${Math.round(w)}px"` : ''}>`);
        }
        break;
      }
      case '\n': case '\0': case '\u0010': case '\u0011': case '\u0012': case '\u0013': case '\u0014': case '\u0015':
      case '\u001E': case '\u001F':
        break;
      default: {
        const ts = styleAt(i);
        if (ts !== chunkStyle) { flush(); chunkStyle = ts; }
        chunk += ch;
      }
    }
  }
  flush();
  if (line.length) out.push(`<p>${line.join('')}</p>`);
  closeList();
  return out.join('\n');
}

function cellText(cell: ICellData | undefined, shown?: string): string {
  if (shown !== undefined) return shown;
  if (!cell) return '';
  if (richStream(cell)) return richStream(cell)!.replace(/\r?\n$/, '').replace(/\r/g, '\n');
  if (cell.v === null || cell.v === undefined) return '';
  return String(cell.v);
}

function cellCss(style: IStyleData | null | undefined): string {
  if (!style) return '';
  const css = [textStyleCss(style)];
  const ht = style.ht ? ALIGN[style.ht] : null;
  if (ht) css.push(`text-align:${ht}`);
  if (style.vt === 1) css.push('vertical-align:top');
  if (style.vt === 2) css.push('vertical-align:middle');
  if (style.tb === 3) css.push('white-space:pre-wrap');
  for (const [key, side] of [['t', 'top'], ['b', 'bottom'], ['l', 'left'], ['r', 'right']] as const) {
    const b = style.bd?.[key];
    if (b && b.s) css.push(`border-${side}:${b.s >= 8 ? 2 : 1}px ${[3].includes(b.s) ? 'dotted' : [4, 9].includes(b.s) ? 'dashed' : b.s === 7 ? 'double' : 'solid'} ${safeColor(rgbOf(b.cl)) ?? '#000'}`);
  }
  return css.filter(Boolean).join(';');
}

/**
 * One worksheet as an HTML table, trimmed to the cells that have content.
 * `shown` holds the values as displayed (number formats applied), when the editor can provide them.
 */
export function worksheetToHtml(workbook: Partial<IWorkbookData>, sheet: Partial<IWorksheetData>, shown?: string[][]): string {
  const cells = sheet.cellData ?? {};
  let maxRow = -1;
  let maxColumn = -1;
  for (const [r, row] of Object.entries(cells)) {
    for (const [c, entry] of Object.entries(row ?? {})) {
      const cell = entry as ICellData | undefined;
      if (cellText(cell, shown?.[Number(r)]?.[Number(c)]) !== '' || cell?.s) {
        maxRow = Math.max(maxRow, Number(r));
        maxColumn = Math.max(maxColumn, Number(c));
      }
    }
  }
  for (const m of sheet.mergeData ?? []) {
    if (m.startRow <= maxRow && m.startColumn <= maxColumn) {
      maxRow = Math.max(maxRow, m.endRow);
      maxColumn = Math.max(maxColumn, m.endColumn);
    }
  }
  if (maxRow < 0) return '<p style="color:#71717a">This sheet is empty.</p>';

  const resolve = (s: ICellData['s']): IStyleData | null =>
    !s ? null : typeof s === 'string' ? ((workbook.styles?.[s] ?? null) as IStyleData | null) : s;
  const covered = new Set<string>();
  const spans = new Map<string, { rows: number; cols: number }>();
  for (const m of sheet.mergeData ?? []) {
    spans.set(`${m.startRow}:${m.startColumn}`, { rows: m.endRow - m.startRow + 1, cols: m.endColumn - m.startColumn + 1 });
    for (let r = m.startRow; r <= m.endRow; r++) for (let c = m.startColumn; c <= m.endColumn; c++) {
      if (r !== m.startRow || c !== m.startColumn) covered.add(`${r}:${c}`);
    }
  }
  const widths: string[] = [];
  for (let c = 0; c <= maxColumn; c++) {
    if (sheet.columnData?.[c]?.hd) continue;
    widths.push(`<col style="width:${sheet.columnData?.[c]?.w ?? sheet.defaultColumnWidth ?? 88}px">`);
  }
  const rows: string[] = [];
  for (let r = 0; r <= maxRow; r++) {
    if (sheet.rowData?.[r]?.hd) continue;
    const tds: string[] = [];
    for (let c = 0; c <= maxColumn; c++) {
      if (sheet.columnData?.[c]?.hd || covered.has(`${r}:${c}`)) continue;
      const cell = cells[r]?.[c];
      const span = spans.get(`${r}:${c}`);
      const style = resolve(cell?.s);
      const text = cellText(cell, shown?.[r]?.[c]);
      const numeric = typeof cell?.v === 'number' && !style?.ht;
      const css = [cellCss(style), numeric ? 'text-align:right' : ''].filter(Boolean).join(';');
      tds.push(`<td${span ? ` rowspan="${span.rows}" colspan="${span.cols}"` : ''}${css ? ` style="${css}"` : ''}>${esc(text)}</td>`);
    }
    const h = sheet.rowData?.[r]?.h;
    rows.push(`<tr${h ? ` style="height:${h}px"` : ''}>${tds.join('')}</tr>`);
  }
  return `<table class="sheet"><colgroup>${widths.join('')}</colgroup>${rows.join('')}</table>`;
}

export function printableDocument(title: string, body: string, kind: 'doc' | 'sheet'): string {
  const extra = kind === 'sheet'
    ? `@page{size:landscape;margin:10mm}table.sheet{border-collapse:collapse;table-layout:fixed;font-size:9pt}table.sheet td{border:1px solid #e4e4e7;padding:2px 4px;overflow:hidden;white-space:nowrap;vertical-align:bottom}`
    : `body{max-width:180mm;margin:0 auto}p{margin:0 0 6px}h1{font-size:20pt;margin:12px 0 8px}h2{font-size:16pt;margin:10px 0 6px}h3{font-size:13pt;margin:8px 0 4px}table{border-collapse:collapse;width:100%;margin:6px 0}td{border:1px solid #d4d4d8;padding:4px 6px;vertical-align:top}ul,ol{margin:0 0 6px;padding-left:24px}`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${PAGE_CSS}${extra}</style></head><body>${kind === 'sheet' ? `<h1 class="doc-title">${esc(title)}</h1>` : ''}${body}</body></html>`;
}

/** Prints HTML from a hidden frame. The browser's print dialog offers "Save as PDF". */
export function printHtml(html: string): void {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  // Scripts stay off: the content is the user's own text, but it is still escaped HTML from a document.
  frame.setAttribute('sandbox', 'allow-modals allow-same-origin');
  frame.srcdoc = html;
  frame.onload = () => {
    const win = frame.contentWindow;
    if (!win) return;
    const cleanup = () => setTimeout(() => frame.remove(), 500);
    win.addEventListener('afterprint', cleanup, { once: true });
    win.focus();
    win.print();
    setTimeout(cleanup, 60_000);
  };
  document.body.appendChild(frame);
}
