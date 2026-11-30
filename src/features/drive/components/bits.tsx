import type { ReactNode } from 'react';
import { Archive, File, FileAudio, FileImage, FileSpreadsheet, FileText, FileVideo, Folder, Presentation, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { fileType, type FileType } from '../lib';
import type { ItemKind } from '../types';

const ICONS: Record<FileType, { icon: LucideIcon; tone: string }> = {
  image: { icon: FileImage, tone: 'text-violet-500' },
  video: { icon: FileVideo, tone: 'text-rose-500' },
  audio: { icon: FileAudio, tone: 'text-amber-500' },
  pdf: { icon: FileText, tone: 'text-red-500' },
  text: { icon: FileText, tone: 'text-muted-foreground' },
  sheet: { icon: FileSpreadsheet, tone: 'text-green-600 dark:text-green-400' },
  doc: { icon: FileText, tone: 'text-blue-500' },
  slides: { icon: Presentation, tone: 'text-orange-500' },
  archive: { icon: Archive, tone: 'text-muted-foreground' },
  other: { icon: File, tone: 'text-muted-foreground' },
};

export function ItemIcon({ kind, name, mime, className }: { kind: ItemKind; name: string; mime?: string | null; className?: string }) {
  if (kind === 'folder') return <Folder className={cn('h-4 w-4 shrink-0 fill-primary/15 text-primary', className)} aria-hidden />;
  const { icon: Icon, tone } = ICONS[fileType(name, mime ?? null)];
  return <Icon className={cn('h-4 w-4 shrink-0', tone, className)} aria-hidden />;
}

export function EmptyState({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border px-6 py-16 text-center">
      <Icon className="h-8 w-8 text-muted-foreground" aria-hidden />
      <p className="mt-3 text-[14px] font-medium">{title}</p>
      {children ? <p className="mt-1 max-w-sm text-[13px] text-muted-foreground">{children}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function RowSkeleton() {
  return (
    <div className="space-y-2" aria-busy="true">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-10 animate-pulse rounded-md bg-muted/60" />
      ))}
    </div>
  );
}
