import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Building2, HardDrive, History, LayoutGrid, LockKeyhole, PlugZap, Plus, StickyNote, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { usePermissions } from '@/hooks/usePermissions';
import { useDriveUnreadActivity, useDrives } from '../api';
import { canEdit, driveHref } from '../lib';
import { NewDriveDialog } from './dialogs';

export default function DriveSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const { can } = usePermissions();
  const { data: drives = [], isLoading } = useDrives();
  const { data: unreadActivity = [] } = useDriveUnreadActivity();
  const [newOpen, setNewOpen] = useState(false);
  const activeId = /^\/drive\/([^/]+)/.exec(pathname)?.[1];

  const row = (href: string, label: string, icon: ReactNode, isActive: boolean, nested = false, trailing?: ReactNode) => (
    <Link
      to={href}
      onClick={onNavigate}
      aria-current={isActive ? 'page' : undefined}
      className={cn(
        'flex h-8 items-center gap-2 rounded-md px-2 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring',
        nested && 'pl-8',
        isActive ? 'sidebar-item-active' : 'text-sidebar-foreground hover:bg-sidebar-accent/60',
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
    </Link>
  );

  return (
    <nav aria-label="Drives" className="px-2 pb-4 pt-2">
      {row('/drive', 'All drives', <LayoutGrid className="h-4 w-4 shrink-0" aria-hidden />, pathname === '/drive')}
      {can('settings.manage') ? row('/drive/setup', 'Storage connection', <PlugZap className="h-4 w-4 shrink-0" aria-hidden />, pathname === '/drive/setup') : null}
      <div className="mt-3 flex h-7 items-center px-2">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Your drives</span>
        {can('drive.create') ? (
          <button
            type="button"
            aria-label="New drive"
            onClick={() => setNewOpen(true)}
            className="ml-auto flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>
      {isLoading ? (
        <div className="space-y-2 px-2 pt-1" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-4 w-3/4 animate-pulse rounded bg-muted" />
          ))}
        </div>
      ) : drives.length === 0 ? (
        <p className="px-2 py-1 text-[12px] text-muted-foreground">No drives yet</p>
      ) : (
        <ul>
          {drives.map((d) => {
            const Icon = d.is_company ? Building2 : HardDrive;
            const base = driveHref(d.id);
            const browsing = pathname === base || pathname.startsWith(`${base}/folder/`);
            return (
              <li key={d.id}>
                {row(
                  base,
                  d.name,
                  <Icon className="h-4 w-4 shrink-0 opacity-80" aria-hidden />,
                  browsing,
                  false,
                  d.locked ? <LockKeyhole className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="Locked" /> : null,
                )}
                {activeId === d.id ? (
                  <>
                    {row(`${base}/notes`, 'Notes', <StickyNote className="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden />, pathname === `${base}/notes`, true)}
                    {row(`${base}/activity`, 'Activity', <History className="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden />, pathname === `${base}/activity`, true, unreadActivity.find((entry) => entry.drive_id === d.id)?.unread_count ? <span className="rounded-full bg-primary px-1.5 text-[10px] font-semibold text-primary-foreground">{unreadActivity.find((entry) => entry.drive_id === d.id)?.unread_count}</span> : null)}
                    {canEdit(d.my_role)
                      ? row(`${base}/trash`, 'Trash', <Trash2 className="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden />, pathname === `${base}/trash`, true)
                      : null}
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {can('drive.create') ? <NewDriveDialog open={newOpen} onOpenChange={setNewOpen} /> : null}
    </nav>
  );
}
