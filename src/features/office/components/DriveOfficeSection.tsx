import { Link } from 'react-router-dom';
import { FilePlus2, FileSpreadsheet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useDriveOfficeItems } from '../api';
import { useCreateOfficeDocument } from '../actions';
import { officeHref, relativeTime } from '../lib';
import { KindTile } from './bits';

/**
 * The Docs and Sheets filed in a Drive folder, shown above its files. Drive editors
 * can start a new one right here; it is filed in this folder.
 */
export function DriveOfficeSection({ driveId, folderId, canCreate, filter }: {
  driveId: string;
  folderId: string | null;
  canCreate: boolean;
  filter: string;
}) {
  const { data = [] } = useDriveOfficeItems(driveId, folderId);
  const { create, pending } = useCreateOfficeDocument();
  const q = filter.trim().toLowerCase();
  const items = q ? data.filter((d) => d.title.toLowerCase().includes(q)) : data;
  if (items.length === 0 && !canCreate) return null;

  return (
    <section aria-label="Docs and Sheets" className="mb-4">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-[12px] font-medium text-muted-foreground">Docs and Sheets</h3>
        {canCreate ? (
          <div className="ml-auto flex gap-1.5">
            <Button variant="ghost" size="sm" className="h-7 gap-1.5 text-[12px]" disabled={pending} onClick={() => void create('doc', { driveId, folderId })}>
              <FilePlus2 className="h-3.5 w-3.5" /> New doc
            </Button>
            <Button variant="ghost" size="sm" className="h-7 gap-1.5 text-[12px]" disabled={pending} onClick={() => void create('sheet', { driveId, folderId })}>
              <FileSpreadsheet className="h-3.5 w-3.5" /> New sheet
            </Button>
          </div>
        ) : null}
      </div>
      {items.length > 0 ? (
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((d) => (
            <li key={d.id}>
              <Link
                to={officeHref(d.kind, d.id)}
                className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 transition-colors hover:border-foreground/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <KindTile kind={d.kind} className="h-8 w-8" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{d.title}</span>
                  <span className="block text-[11px] text-muted-foreground">Changed {relativeTime(d.updated_at).toLowerCase()}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
