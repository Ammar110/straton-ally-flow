/**
 * The Univer editor itself. Loaded on demand (React.lazy) so none of Univer reaches
 * the rest of Flow's bundle. Only open-source (Apache-2.0) Univer presets are used.
 */
import { useEffect, useRef } from 'react';
import { createUniver, LocaleType, mergeLocales, defaultTheme, type FUniver, type Univer } from '@univerjs/presets';
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core';
import { UniverSheetsFilterPreset } from '@univerjs/preset-sheets-filter';
import { UniverSheetsSortPreset } from '@univerjs/preset-sheets-sort';
import { UniverSheetsConditionalFormattingPreset } from '@univerjs/preset-sheets-conditional-formatting';
import { UniverSheetsDataValidationPreset } from '@univerjs/preset-sheets-data-validation';
import { UniverSheetsFindReplacePreset } from '@univerjs/preset-sheets-find-replace';
import { UniverSheetsHyperLinkPreset } from '@univerjs/preset-sheets-hyper-link';
import { UniverSheetsDrawingPreset } from '@univerjs/preset-sheets-drawing';
import { UniverDocsCorePreset } from '@univerjs/preset-docs-core';
import { UniverDocsDrawingPreset } from '@univerjs/preset-docs-drawing';
import { UniverDocsHyperLinkPreset } from '@univerjs/preset-docs-hyper-link';
import sheetsCoreEnUS from '@univerjs/preset-sheets-core/locales/en-US';
import sheetsFilterEnUS from '@univerjs/preset-sheets-filter/locales/en-US';
import sheetsSortEnUS from '@univerjs/preset-sheets-sort/locales/en-US';
import sheetsCfEnUS from '@univerjs/preset-sheets-conditional-formatting/locales/en-US';
import sheetsDvEnUS from '@univerjs/preset-sheets-data-validation/locales/en-US';
import sheetsFindEnUS from '@univerjs/preset-sheets-find-replace/locales/en-US';
import sheetsLinkEnUS from '@univerjs/preset-sheets-hyper-link/locales/en-US';
import sheetsDrawingEnUS from '@univerjs/preset-sheets-drawing/locales/en-US';
import docsCoreEnUS from '@univerjs/preset-docs-core/locales/en-US';
import docsDrawingEnUS from '@univerjs/preset-docs-drawing/locales/en-US';
import docsLinkEnUS from '@univerjs/preset-docs-hyper-link/locales/en-US';
import '@univerjs/preset-sheets-core/lib/index.css';
import '@univerjs/preset-sheets-filter/lib/index.css';
import '@univerjs/preset-sheets-sort/lib/index.css';
import '@univerjs/preset-sheets-conditional-formatting/lib/index.css';
import '@univerjs/preset-sheets-data-validation/lib/index.css';
import '@univerjs/preset-sheets-find-replace/lib/index.css';
import '@univerjs/preset-sheets-hyper-link/lib/index.css';
import '@univerjs/preset-sheets-drawing/lib/index.css';
import '@univerjs/preset-docs-core/lib/index.css';
import '@univerjs/preset-docs-drawing/lib/index.css';
import '@univerjs/preset-docs-hyper-link/lib/index.css';
import './univer-flow.css';
import type { OfficeKind } from '../types';
import { blockedWhenReadOnly, changesFile } from './events';

/** What the page around the editor can ask of it. */
export interface UniverHostHandle {
  /** The current JSON snapshot, ready to save. */
  snapshot(): Record<string, unknown> | null;
  /** Sheets only: every formula, including ones Univer stores once for a copied block. */
  formulas(): Record<string, string[][]>;
  /** Sheets only: the active sheet's id and its values as shown (number formats applied). */
  activeSheet(): { id: string; shown: string[][] } | null;
}

export interface UniverHostProps {
  kind: OfficeKind;
  /** Document id; becomes the Univer unit id. */
  unitId: string;
  title: string;
  content: Record<string, unknown>;
  readOnly: boolean;
  dark: boolean;
  /** Phone layout: no toolbar or formula bar. */
  compact: boolean;
  /** A change that belongs in the saved snapshot happened. */
  onChange: () => void;
  /** The editor is built; the handle works until the editor is disposed. */
  onReady?: (handle: UniverHostHandle) => void;
  onError?: (error: unknown) => void;
}

// Images are stored inside the document, which the database caps at 10 MB.
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

// Flow's indigo accent and neutral greys in Univer's colour scales.
const flowTheme = {
  ...defaultTheme,
  primary: {
    50: '#eef0ff', 100: '#e0e3ff', 200: '#c7cbfe', 300: '#a5acfc', 400: '#8188f8',
    500: '#6366f1', 600: '#4f52e0', 700: '#4338ca', 800: '#3730a3', 900: '#312e81',
  },
  gray: {
    0: '#ffffff', 50: '#fafafa', 100: '#f4f4f5', 200: '#e4e4e7', 300: '#d4d4d8', 400: '#a1a1aa',
    500: '#71717a', 600: '#52525b', 700: '#3f3f46', 800: '#27272a', 900: '#18181b', 1000: '#09090b',
  },
} as typeof defaultTheme;

function blankDocument(unitId: string, title: string) {
  return {
    id: unitId,
    title,
    body: { dataStream: '\r\n', textRuns: [], paragraphs: [{ startIndex: 0, paragraphId: 'p0' }], sectionBreaks: [{ startIndex: 1 }] },
    documentStyle: {
      pageSize: { width: 595, height: 842 },
      marginTop: 72, marginBottom: 72, marginRight: 72, marginLeft: 72,
    },
  };
}

function hasBody(content: Record<string, unknown>) {
  const body = content.body as { dataStream?: string } | undefined;
  return typeof body?.dataStream === 'string' && body.dataStream.length > 0;
}

export default function UniverHost(props: UniverHostProps) {
  const { kind, unitId, title, content, readOnly, dark, compact } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<FUniver | null>(null);
  const callbacks = useRef(props);
  callbacks.current = props;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    let created: Univer | null = null;
    const disposers: Array<{ dispose(): void }> = [];
    try {
      const shared = {
        container,
        header: !readOnly && !compact,
        toolbar: !readOnly && !compact,
        contextMenu: !readOnly,
        disableAutoFocus: true,
      } as const;
      const { univer, univerAPI } = kind === 'sheet'
        ? createUniver({
          locale: LocaleType.EN_US,
          locales: {
            [LocaleType.EN_US]: mergeLocales(sheetsCoreEnUS, sheetsFilterEnUS, sheetsSortEnUS, sheetsCfEnUS, sheetsDvEnUS, sheetsFindEnUS, sheetsLinkEnUS, sheetsDrawingEnUS),
          },
          theme: flowTheme,
          darkMode: dark,
          presets: [
            UniverSheetsCorePreset({ ...shared, formulaBar: !readOnly && !compact, footer: { menus: !readOnly, addSheetButtonConfig: { show: !readOnly }, zoomSlider: !compact } }),
            UniverSheetsFilterPreset(),
            UniverSheetsSortPreset(),
            UniverSheetsConditionalFormattingPreset(),
            UniverSheetsDataValidationPreset(),
            UniverSheetsFindReplacePreset(),
            UniverSheetsHyperLinkPreset(),
            UniverSheetsDrawingPreset({ allowImageSize: MAX_IMAGE_BYTES }),
          ],
        })
        : createUniver({
          locale: LocaleType.EN_US,
          locales: { [LocaleType.EN_US]: mergeLocales(docsCoreEnUS, docsDrawingEnUS, docsLinkEnUS) },
          theme: flowTheme,
          darkMode: dark,
          presets: [
            UniverDocsCorePreset({ ...shared, footer: !compact }),
            UniverDocsDrawingPreset(),
            UniverDocsHyperLinkPreset(),
          ],
        });
      created = univer;
      apiRef.current = univerAPI;

      if (kind === 'sheet') {
        const workbook = univerAPI.createWorkbook({ ...(content as object), id: unitId, name: title });
        if (readOnly) workbook.setEditable(false);
      } else {
        const data = hasBody(content) ? { ...(content as object), id: unitId, title } : blankDocument(unitId, title);
        const doc = univerAPI.createDocument(data as Parameters<FUniver['createDocument']>[0]);
        if (readOnly) void doc.getPermission().setReadOnly();
      }

      if (readOnly) {
        disposers.push(univerAPI.addEvent(univerAPI.Event.BeforeCommandExecute, (event) => {
          if (blockedWhenReadOnly(event, unitId)) event.cancel = true;
        }));
      }
      disposers.push(univerAPI.addEvent(univerAPI.Event.CommandExecuted, (event) => {
        if (!disposed && !readOnly && changesFile(event, unitId)) callbacks.current.onChange();
      }));
      callbacks.current.onReady?.(makeHandle(kind, univerAPI));
    } catch (error) {
      callbacks.current.onError?.(error);
    }
    return () => {
      disposed = true;
      for (const d of disposers) d.dispose();
      apiRef.current = null;
      // Univer tears down its React roots synchronously; let React finish this commit first.
      // Until then the handle still works, so the page can take a last snapshot while leaving.
      const univer = created;
      setTimeout(() => univer?.dispose(), 0);
    };
    // The editor is rebuilt (by key) when the content, mode or layout changes; theme changes are applied live below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    apiRef.current?.toggleDarkMode(dark);
  }, [dark]);



  return <div ref={containerRef} className="univer-flow h-full w-full" data-kind={kind} />;
}

function makeHandle(kind: OfficeKind, api: FUniver): UniverHostHandle {
  return {
    snapshot() {
      try {
        if (kind === 'sheet') return (api.getActiveWorkbook()?.save() ?? null) as unknown as Record<string, unknown> | null;
        return (api.getActiveDocument()?.save() ?? null) as unknown as Record<string, unknown> | null;
      } catch {
        return null; // already disposed
      }
    },
    formulas() {
      const workbook = api.getActiveWorkbook();
      if (!workbook) return {};
      const out: Record<string, string[][]> = {};
      for (const sheet of workbook.getSheets()) {
        const lastRow = sheet.getLastRow();
        const lastColumn = sheet.getLastColumn();
        if (lastRow < 0 || lastColumn < 0) continue;
        out[sheet.getSheetId()] = sheet.getRange(0, 0, lastRow + 1, lastColumn + 1).getFormulas();
      }
      return out;
    },
    activeSheet() {
      const sheet = api.getActiveWorkbook()?.getActiveSheet();
      if (!sheet) return null;
      const lastRow = sheet.getLastRow();
      const lastColumn = sheet.getLastColumn();
      const shown = lastRow < 0 || lastColumn < 0 ? [] : sheet.getRange(0, 0, lastRow + 1, lastColumn + 1).getDisplayValues();
      return { id: sheet.getSheetId(), shown };
    },
  };
}
