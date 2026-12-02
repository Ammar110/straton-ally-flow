import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { officeApi, useOfficeMutation } from './api';
import { officeHref, titleFromFileName } from './lib';
import type { OfficeKind } from './types';

const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

/** Creates an empty Doc or Sheet and opens it. */
export function useCreateOfficeDocument() {
  const navigate = useNavigate();
  const create = useOfficeMutation(officeApi.create);
  return {
    pending: create.isPending,
    async create(kind: OfficeKind, options: { driveId?: string | null; folderId?: string | null } = {}) {
      try {
        const id = await create.mutateAsync({ kind, title: kind === 'doc' ? 'Untitled document' : 'Untitled spreadsheet', ...options });
        navigate(officeHref(kind, id));
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'The document couldn\'t be created');
      }
    },
  };
}

/** Turns an .xlsx or .csv file into a new Sheet. */
export async function importSpreadsheet(file: File, options: { driveId?: string | null; folderId?: string | null } = {}): Promise<string> {
  if (file.size > MAX_IMPORT_BYTES) throw new Error('That file is larger than 20 MB.');
  const title = titleFromFileName(file.name);
  const lower = file.name.toLowerCase();
  let content: unknown;
  if (lower.endsWith('.csv') || lower.endsWith('.tsv') || file.type === 'text/csv') {
    const { parseCsv, csvToWorkbook } = await import('./convert/csv');
    content = csvToWorkbook(parseCsv(await file.text()), 'import', title);
  } else if (lower.endsWith('.xlsx')) {
    const { xlsxToWorkbook } = await import('./convert/xlsx');
    content = await xlsxToWorkbook(await file.arrayBuffer(), 'import', title);
  } else {
    throw new Error('Choose an .xlsx or .csv file. Older .xls files need to be saved as .xlsx first.');
  }
  return officeApi.create({ kind: 'sheet', title, content, ...options });
}

