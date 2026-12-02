import { FileSpreadsheet, FileText } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { OfficeKind } from '../types';

/** Docs are blue, Sheets green, the same tones Drive uses for these file types. */
export function KindIcon({ kind, className }: { kind: OfficeKind; className?: string }) {
  return kind === 'sheet'
    ? <FileSpreadsheet className={cn('h-4 w-4 shrink-0 text-green-600 dark:text-green-400', className)} aria-hidden />
    : <FileText className={cn('h-4 w-4 shrink-0 text-blue-500', className)} aria-hidden />;
}

export function KindTile({ kind, className }: { kind: OfficeKind; className?: string }) {
  return (
    <span className={cn(
      'flex h-9 w-9 shrink-0 items-center justify-center rounded-md',
      kind === 'sheet' ? 'bg-green-500/10' : 'bg-blue-500/10',
      className,
    )}>
      <KindIcon kind={kind} className="h-[18px] w-[18px]" />
    </span>
  );
}
