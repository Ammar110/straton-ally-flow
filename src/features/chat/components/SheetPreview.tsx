import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { cn } from '@/lib/utils';

const MAX_ROWS = 2000;
const MAX_COLUMNS = 120;

interface Cell {
  text: string;
  style?: CSSProperties;
  /** Merged over this many columns and rows. 0: hidden under another cell. */
  colSpan?: number;
  rowSpan?: number;
  numeric?: boolean;
}

export interface Sheet {
  name: string;
  rows: (Cell | undefined)[][];
  widths: number[];
  heights: number[];
  truncated: boolean;
}

// ------------------------------------------------------------------ CSV

/** Comma (or semicolon, or tab) separated values, with quoted fields. */
export function parseCsv(text: string): string[][] {
  const sample = text.slice(0, 2000);
  const delimiter = [',', ';', '\t'].sort((a, b) => sample.split(b).length - sample.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === delimiter) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field); rows.push(row); row = []; field = '';
      if (rows.length >= MAX_ROWS) return rows;
    } else field += c;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

export function csvSheet(text: string, name: string): Sheet {
  const all = parseCsv(text.replace(/^\uFEFF/, ''));
  const rows = all.map((r, index) => r.slice(0, MAX_COLUMNS).map((value) => ({
    text: value,
    numeric: /^-?[\d.,]+%?$/.test(value.trim()) && value.trim() !== '',
    style: index === 0 ? { fontWeight: 600 } : undefined,
  })));
  const columns = Math.max(0, ...rows.map((r) => r.length));
  return { name, rows, widths: Array(columns).fill(0), heights: [], truncated: all.length >= MAX_ROWS };
}

// ------------------------------------------------------------------ XLSX

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const kids = (el: Element | null | undefined, name: string) => (el ? Array.from(el.getElementsByTagNameNS(NS_MAIN, name)) : []);
const kid = (el: Element | null | undefined, name: string) => kids(el, name)[0] ?? null;
const attr = (el: Element | null | undefined, name: string) => el?.getAttribute(name) ?? null;

/** "BC12" -> column 54, row 11 (both from 0). */
export function cellAddress(ref: string): [number, number] {
  const match = /^([A-Z]+)(\d+)$/.exec(ref.toUpperCase());
  if (!match) return [0, 0];
  let column = 0;
  for (const letter of match[1]) column = column * 26 + (letter.charCodeAt(0) - 64);
  return [column - 1, Number(match[2]) - 1];
}

export function columnName(index: number) {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

const DEFAULT_THEME = ['FFFFFF', '000000', 'E7E6E6', '44546A', '4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47', '0563C1', '954F72'];

function tint(hex: string, amount: number) {
  const channels = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mixed = channels.map((c) => Math.round(amount < 0 ? c * (1 + amount) : c + (255 - c) * amount));
  return mixed.map((c) => c.toString(16).padStart(2, '0')).join('');
}

function color(el: Element | null, theme: string[]): string | undefined {
  if (!el) return undefined;
  const rgb = attr(el, 'rgb');
  let hex: string | undefined;
  if (rgb && /^[0-9A-F]{6,8}$/i.test(rgb)) hex = rgb.slice(-6);
  const themeIndex = attr(el, 'theme');
  if (!hex && themeIndex !== null) hex = theme[Number(themeIndex)];
  if (!hex && attr(el, 'indexed') === '64') return undefined;
  if (!hex) return undefined;
  const t = Number(attr(el, 'tint') ?? 0);
  return `#${t ? tint(hex, t) : hex}`;
}

const DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function formatNumber(raw: string, numFmt: number, code: string | undefined): string {
  const value = Number(raw);
  if (!Number.isFinite(value)) return raw;
  const isDate = DATE_FORMATS.has(numFmt) || (code !== undefined && /(^|[^"\\])[dmyhs]/i.test(code.replace(/"[^"]*"/g, '')) && !/^[#0.,%]+$/.test(code));
  if (isDate) {
    const ms = Math.round((value - 25569) * 86400 * 1000);
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return raw;
    const hasTime = value % 1 !== 0 || /[hs]/i.test(code ?? '') || [18, 19, 20, 21, 22, 45, 46, 47].includes(numFmt);
    const hasDate = value >= 1 || ![18, 19, 20, 21, 45, 46, 47].includes(numFmt);
    return new Intl.DateTimeFormat(undefined, {
      ...(hasDate ? { year: 'numeric', month: 'short', day: 'numeric' } : {}),
      ...(hasTime ? { hour: 'numeric', minute: '2-digit' } : {}),
      timeZone: 'UTC',
    }).format(date);
  }
  if (numFmt === 9 || numFmt === 10 || code?.includes('%')) {
    const decimals = numFmt === 10 ? 2 : (/\.(0+)%/.exec(code ?? '')?.[1].length ?? 0);
    return `${(value * 100).toFixed(decimals)}%`;
  }
  const decimals = /\.(0+)/.exec(code ?? '')?.[1].length ?? ([2, 4].includes(numFmt) ? 2 : undefined);
  const grouped = numFmt === 3 || numFmt === 4 || (code?.includes('#,##') ?? false);
  if (decimals !== undefined || grouped) {
    return value.toLocaleString(undefined, { minimumFractionDigits: decimals ?? 0, maximumFractionDigits: decimals ?? 0, useGrouping: grouped });
  }
  // General: as Excel shows it, without float noise.
  return String(Number(value.toPrecision(15)));
}

export async function xlsxSheets(data: ArrayBuffer): Promise<Sheet[]> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(data);
  const read = async (path: string) => {
    const file = zip.file(path.replace(/^\//, ''));
    return file ? new DOMParser().parseFromString(await file.async('text'), 'application/xml') : null;
  };
  const workbook = await read('xl/workbook.xml');
  if (!workbook) throw new Error('This is not an Excel workbook.');
  const rels = await read('xl/_rels/workbook.xml.rels');
  const targets = new Map(Array.from(rels?.getElementsByTagName('Relationship') ?? []).map((r) => [attr(r, 'Id'), attr(r, 'Target')]));

  const shared = await read('xl/sharedStrings.xml');
  const strings = kids(shared?.documentElement, 'si').map((si) => kids(si, 't').map((t) => t.textContent ?? '').join(''));

  const themeDoc = await read('xl/theme/theme1.xml');
  const theme = [...DEFAULT_THEME];
  if (themeDoc) {
    const scheme = themeDoc.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', 'clrScheme')[0];
    const order = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
    order.forEach((name, index) => {
      const el = scheme?.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', name)[0];
      const value = el?.firstElementChild?.getAttribute('lastClr') ?? el?.firstElementChild?.getAttribute('val');
      if (value && /^[0-9A-F]{6}$/i.test(value)) theme[index] = value;
    });
  }

  const stylesDoc = await read('xl/styles.xml');
  const numFmts = new Map(kids(stylesDoc?.documentElement, 'numFmt').map((f) => [Number(attr(f, 'numFmtId')), attr(f, 'formatCode') ?? '']));
  const fonts = kids(kid(stylesDoc?.documentElement, 'fonts'), 'font').map((f): CSSProperties => {
    const style: CSSProperties = {};
    if (kid(f, 'b') && attr(kid(f, 'b'), 'val') !== '0') style.fontWeight = 700;
    if (kid(f, 'i') && attr(kid(f, 'i'), 'val') !== '0') style.fontStyle = 'italic';
    const lines = [kid(f, 'u') ? 'underline' : '', kid(f, 'strike') ? 'line-through' : ''].filter(Boolean).join(' ');
    if (lines) style.textDecoration = lines;
    const size = Number(attr(kid(f, 'sz'), 'val'));
    if (size) style.fontSize = `${size}pt`;
    const c = color(kid(f, 'color'), theme);
    if (c) style.color = c;
    const family = attr(kid(f, 'name'), 'val');
    if (family) style.fontFamily = `"${family.replace(/"/g, '')}", Calibri, Arial, sans-serif`;
    return style;
  });
  const fills = kids(kid(stylesDoc?.documentElement, 'fills'), 'fill').map((f) => {
    const pattern = kid(f, 'patternFill');
    if (!pattern || attr(pattern, 'patternType') === 'none') return undefined;
    return color(kid(pattern, 'fgColor'), theme) ?? color(kid(pattern, 'bgColor'), theme);
  });
  const borders = kids(kid(stylesDoc?.documentElement, 'borders'), 'border').map((b): CSSProperties => {
    const style: CSSProperties = {};
    for (const side of ['left', 'right', 'top', 'bottom'] as const) {
      const el = kid(b, side);
      const kind = attr(el, 'style');
      if (!kind) continue;
      const width = kind === 'thick' ? 3 : kind === 'medium' ? 2 : 1;
      const line = kind === 'dashed' ? 'dashed' : kind === 'dotted' ? 'dotted' : kind === 'double' ? 'double' : 'solid';
      style[`border${side[0].toUpperCase()}${side.slice(1)}` as 'borderLeft'] = `${width}px ${line} ${color(kid(el, 'color'), theme) ?? '#000'}`;
    }
    return style;
  });
  const formats = kids(kid(stylesDoc?.documentElement, 'cellXfs'), 'xf').map((xf) => {
    const style: CSSProperties = { ...fonts[Number(attr(xf, 'fontId') ?? 0)], ...borders[Number(attr(xf, 'borderId') ?? 0)] };
    const fill = fills[Number(attr(xf, 'fillId') ?? 0)];
    if (fill) style.background = fill;
    const align = kid(xf, 'alignment');
    const horizontal = attr(align, 'horizontal');
    if (horizontal && ['left', 'center', 'right', 'justify'].includes(horizontal)) style.textAlign = horizontal as CSSProperties['textAlign'];
    const vertical = attr(align, 'vertical');
    if (vertical) style.verticalAlign = vertical === 'center' ? 'middle' : (vertical as CSSProperties['verticalAlign']);
    if (attr(align, 'wrapText') === '1') style.whiteSpace = 'pre-wrap';
    const numFmt = Number(attr(xf, 'numFmtId') ?? 0);
    return { style, numFmt, code: numFmts.get(numFmt) };
  });

  const sheets: Sheet[] = [];
  for (const entry of kids(workbook.documentElement, 'sheet')) {
    if (attr(entry, 'state') === 'hidden' || attr(entry, 'state') === 'veryHidden') continue;
    const target = targets.get(entry.getAttributeNS(NS_REL, 'id') ?? attr(entry, 'r:id'));
    if (!target) continue;
    const doc = await read(target.startsWith('/') ? target : `xl/${target}`);
    if (!doc) continue;
    const rows: (Cell | undefined)[][] = [];
    const heights: number[] = [];
    let truncated = false;
    for (const row of kids(doc.documentElement, 'row')) {
      const r = Number(attr(row, 'r') ?? rows.length + 1) - 1;
      if (r >= MAX_ROWS) { truncated = true; break; }
      if (attr(row, 'ht')) heights[r] = Number(attr(row, 'ht'));
      if (attr(row, 'hidden') === '1') continue;
      for (const c of kids(row, 'c')) {
        const [column] = cellAddress(attr(c, 'r') ?? 'A1');
        if (column >= MAX_COLUMNS) { truncated = true; continue; }
        const type = attr(c, 't');
        const raw = kid(c, 'v')?.textContent ?? '';
        const format = formats[Number(attr(c, 's') ?? 0)] ?? { style: {}, numFmt: 0, code: undefined };
        let text = raw;
        let numeric = false;
        if (type === 's') text = strings[Number(raw)] ?? '';
        else if (type === 'inlineStr') text = kids(kid(c, 'is'), 't').map((t) => t.textContent ?? '').join('');
        else if (type === 'b') text = raw === '1' ? 'TRUE' : 'FALSE';
        else if (type === 'e' || type === 'str') text = raw;
        else if (raw !== '') { text = formatNumber(raw, format.numFmt, format.code); numeric = true; }
        (rows[r] ??= [])[column] = { text, style: format.style, numeric };
      }
    }
    for (const merge of kids(doc.documentElement, 'mergeCell')) {
      const [from, to] = (attr(merge, 'ref') ?? '').split(':');
      if (!from || !to) continue;
      const [c1, r1] = cellAddress(from);
      const [c2, r2] = cellAddress(to);
      if (r1 >= MAX_ROWS || c1 >= MAX_COLUMNS) continue;
      for (let r = r1; r <= Math.min(r2, MAX_ROWS - 1); r += 1) {
        for (let c = c1; c <= Math.min(c2, MAX_COLUMNS - 1); c += 1) {
          (rows[r] ??= [])[c] = r === r1 && c === c1
            ? { ...(rows[r][c] ?? { text: '' }), colSpan: Math.min(c2, MAX_COLUMNS - 1) - c1 + 1, rowSpan: Math.min(r2, MAX_ROWS - 1) - r1 + 1 }
            : { text: '', colSpan: 0 };
        }
      }
    }
    const widths: number[] = [];
    for (const col of kids(doc.documentElement, 'col')) {
      const width = Number(attr(col, 'width'));
      const hidden = attr(col, 'hidden') === '1';
      for (let i = Number(attr(col, 'min')) - 1; i < Math.min(Number(attr(col, 'max')), MAX_COLUMNS); i += 1) widths[i] = hidden ? 0 : Math.round(width * 7 + 5);
    }
    sheets.push({ name: attr(entry, 'name') ?? `Sheet ${sheets.length + 1}`, rows, widths, heights, truncated });
  }
  if (sheets.length === 0) throw new Error('This workbook has no sheets to show.');
  return sheets;
}

// ------------------------------------------------------------------ view

export function SheetPreview({ sheets }: { sheets: Sheet[] }) {
  const [index, setIndex] = useState(0);
  const sheet = sheets[Math.min(index, sheets.length - 1)];
  useEffect(() => setIndex(0), [sheets]);
  const columns = useMemo(() => Math.max(1, ...sheet.rows.map((r) => r?.length ?? 0), sheet.widths.length ? Math.min(sheet.widths.length, 26) : 0), [sheet]);
  const rowCount = Math.max(sheet.rows.length, 1);

  return (
    <div className="flex min-h-0 flex-1 flex-col px-2 pb-2 pt-3 sm:px-4">
      <div className="min-h-0 flex-1 overflow-auto rounded-t-lg bg-white text-[13px] text-[#1f2328] shadow-2xl">
        <table className="border-separate border-spacing-0" style={{ fontFamily: 'Calibri, "Segoe UI", Arial, sans-serif' }}>
          <thead>
            <tr>
              <th className="sticky left-0 top-0 z-20 h-6 w-10 min-w-10 border-b border-r border-[#d0d7de] bg-[#f3f4f6]" />
              {Array.from({ length: columns }, (_, c) => (
                <th key={c} className="sticky top-0 z-10 h-6 border-b border-r border-[#d0d7de] bg-[#f3f4f6] px-1 text-[11px] font-medium text-[#57606a]" style={{ minWidth: sheet.widths[c] === 0 ? 0 : sheet.widths[c] || 72, maxWidth: sheet.widths[c] === 0 ? 0 : undefined }}>
                  {columnName(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rowCount }, (_, r) => (
              <tr key={r} style={sheet.heights[r] ? { height: `${sheet.heights[r]}pt` } : undefined}>
                <th className="sticky left-0 z-10 border-b border-r border-[#d0d7de] bg-[#f3f4f6] px-1.5 text-right text-[11px] font-medium text-[#57606a]">{r + 1}</th>
                {Array.from({ length: columns }, (_, c) => {
                  const cell = sheet.rows[r]?.[c];
                  if (cell?.colSpan === 0) return null;
                  return (
                    <td
                      key={c}
                      colSpan={cell?.colSpan}
                      rowSpan={cell?.rowSpan}
                      className={cn('max-w-[480px] overflow-hidden text-ellipsis whitespace-nowrap border-b border-r border-[#e5e7eb] px-1.5 py-0.5 align-bottom', cell?.numeric && 'text-right tabular-nums')}
                      style={cell?.style}
                      title={cell?.text && cell.text.length > 40 ? cell.text : undefined}
                    >
                      {cell?.text}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto rounded-b-lg border-t border-[#d0d7de] bg-[#f3f4f6] px-2 py-1" role="tablist" aria-label="Sheets">
        {sheets.map((s, i) => (
          <button
            key={`${s.name}-${i}`}
            type="button"
            role="tab"
            aria-selected={i === index}
            onClick={() => setIndex(i)}
            className={cn('shrink-0 rounded px-3 py-1 text-[12px] font-medium', i === index ? 'bg-white text-[#1a7f37] shadow-sm' : 'text-[#57606a] hover:bg-white/70')}
          >
            {s.name}
          </button>
        ))}
        {sheet.truncated ? <span className="ml-auto shrink-0 pl-3 text-[11px] text-[#57606a]">Showing the first {MAX_ROWS} rows. Download for the rest.</span> : null}
      </div>
    </div>
  );
}
