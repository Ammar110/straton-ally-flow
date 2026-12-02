import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Building2, HardDrive, History, Loader2, Lock, Search, UserPlus, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useAuth } from '@/hooks/useAuth';
import { useDirectory } from '@/features/chat/api';
import { useDrives, useFolders } from '@/features/drive/api';
import { flattenFolders } from '@/features/drive/lib';
import { officeApi, useOfficeMembers, useOfficeMutation, useOfficeVersions } from '../api';
import { ROLE_LABEL, canManage, formatBytes, relativeTime } from '../lib';
import type { EveryoneRole, MemberRole, OfficeKind, OfficeRole } from '../types';

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || '?';

function PersonAvatar({ name, url }: { name: string; url?: string | null }) {
  return (
    <Avatar className="h-7 w-7">
      {url ? <AvatarImage src={url} alt="" /> : null}
      <AvatarFallback className="text-[11px]">{initials(name)}</AvatarFallback>
    </Avatar>
  );
}

// ------------------------------------------------------------------ title (new, rename, copy)

export function TitleDialog({ open, onOpenChange, heading, label, initial, submitLabel, onSubmit }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  heading: string;
  label?: string;
  initial: string;
  submitLabel: string;
  onSubmit: (title: string) => Promise<unknown>;
}) {
  const [title, setTitle] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setTitle(initial); }, [open, initial]);
  const clean = title.trim();
  const submit = async () => {
    if (!clean || busy) return;
    setBusy(true);
    try {
      await onSubmit(clean);
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'That didn\'t work');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
        </DialogHeader>
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="space-y-2">
          <Label htmlFor="office-title">{label ?? 'Name'}</Label>
          <Input id="office-title" value={title} maxLength={200} autoFocus onChange={(e) => setTitle(e.target.value)} onFocus={(e) => e.currentTarget.select()} />
          <DialogFooter className="pt-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!clean || busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ sharing

const EVERYONE_LABEL: Record<EveryoneRole, string> = {
  none: 'Only people added here',
  viewer: 'Everyone at the company can view',
  editor: 'Everyone at the company can edit',
};

export interface ShareTarget {
  id: string;
  kind: OfficeKind;
  title: string;
  owner_id: string | null;
  drive_id: string | null;
  drive_name: string | null;
  everyone_role: EveryoneRole;
  my_role: OfficeRole;
}

export function ShareDialog({ target, open, onOpenChange, onChanged }: {
  target: ShareTarget;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged?: () => void;
}) {
  const { user } = useAuth();
  const manage = canManage(target.my_role);
  const directory = useDirectory();
  const members = useOfficeMembers(target.id, open);
  const [everyone, setEveryone] = useState<EveryoneRole>(target.everyone_role);
  const [query, setQuery] = useState('');
  const [addRole, setAddRole] = useState<MemberRole>('editor');
  useEffect(() => { if (open) { setEveryone(target.everyone_role); setQuery(''); } }, [open, target.everyone_role]);

  const share = useOfficeMutation((args: { userId: string; role: MemberRole | null }) => officeApi.share(target.id, args.userId, args.role));
  const setEveryoneRole = useOfficeMutation((role: EveryoneRole) => officeApi.setEveryone(target.id, role));

  const memberIds = new Set((members.data ?? []).map((m) => m.user_id));
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 1) return [];
    return directory.people
      .filter((p) => p.user_id !== target.owner_id && !memberIds.has(p.user_id))
      .filter((p) => p.full_name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q))
      .slice(0, 6);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, directory.people, members.data, target.owner_id]);

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      void members.refetch();
      onChanged?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'That didn\'t work');
    }
  };
  const owner = target.owner_id ? directory.byId.get(target.owner_id) : undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="truncate">Share "{target.title}"</DialogTitle>
          <DialogDescription>{manage ? 'Choose who can open and edit this.' : 'Only the owner and people who manage this can change who has access.'}</DialogDescription>
        </DialogHeader>

        {manage ? (
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <div className="flex gap-2">
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Add people by name or email" aria-label="Add people" className="h-9 pl-8" />
              <Select value={addRole} onValueChange={(v) => setAddRole(v as MemberRole)}>
                <SelectTrigger className="h-9 w-[118px] shrink-0" aria-label="Access for people you add"><SelectValue /></SelectTrigger>
                <SelectContent className="z-[110]">
                  <SelectItem value="editor">Can edit</SelectItem>
                  <SelectItem value="viewer">Can view</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {matches.length > 0 ? (
              <ul className="absolute inset-x-0 top-10 z-10 overflow-hidden rounded-md border border-border bg-popover shadow-md">
                {matches.map((p) => (
                  <li key={p.user_id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                      onClick={() => { setQuery(''); void run(() => share.mutateAsync({ userId: p.user_id, role: addRole })); }}
                    >
                      <PersonAvatar name={p.full_name} url={p.avatar_url} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{p.full_name}</span>
                        <span className="block truncate text-[12px] text-muted-foreground">{p.email}</span>
                      </span>
                      <UserPlus className="h-4 w-4 text-muted-foreground" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        <div>
          <p className="mb-1.5 text-[12px] font-medium text-muted-foreground">People with access</p>
          <ScrollArea className="max-h-64">
            <ul className="space-y-1">
              {owner || target.owner_id ? (
                <li className="flex items-center gap-2 py-1">
                  <PersonAvatar name={owner?.full_name ?? 'Owner'} url={owner?.avatar_url} />
                  <span className="min-w-0 flex-1 truncate text-[13px]">{owner?.full_name ?? 'Owner'}{target.owner_id === user?.id ? ' (you)' : ''}</span>
                  <span className="text-[12px] text-muted-foreground">Owner</span>
                </li>
              ) : null}
              {(members.data ?? []).map((m) => {
                const person = directory.byId.get(m.user_id);
                const name = person?.full_name ?? 'Someone';
                return (
                  <li key={m.user_id} className="flex items-center gap-2 py-1">
                    <PersonAvatar name={name} url={person?.avatar_url} />
                    <span className="min-w-0 flex-1 truncate text-[13px]">
                      {name}{m.user_id === user?.id ? ' (you)' : ''}
                      {person && person.status !== 'active' ? <span className="ml-1 text-[12px] text-muted-foreground">· deactivated</span> : null}
                    </span>
                    {manage ? (
                      <Select
                        value={m.role}
                        onValueChange={(v) => void run(() => share.mutateAsync({ userId: m.user_id, role: v === 'remove' ? null : (v as MemberRole) }))}
                      >
                        <SelectTrigger className="h-8 w-[118px]" aria-label={`Access for ${name}`}><SelectValue /></SelectTrigger>
                        <SelectContent className="z-[110]">
                          <SelectItem value="editor">Can edit</SelectItem>
                          <SelectItem value="viewer">Can view</SelectItem>
                          <SelectItem value="remove">Remove</SelectItem>
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="text-[12px] text-muted-foreground">{m.role === 'editor' ? 'Can edit' : 'Can view'}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </ScrollArea>
        </div>

        <div className="space-y-3 border-t border-border pt-3">
          <div className="flex items-center gap-2">
            {everyone === 'none' ? <Lock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /> : <Building2 className="h-4 w-4 shrink-0 text-primary" aria-hidden />}
            <span className="min-w-0 flex-1 text-[13px]">Company access</span>
            {manage ? (
              <Select
                value={everyone}
                onValueChange={(v) => {
                  const role = v as EveryoneRole;
                  setEveryone(role);
                  void run(() => setEveryoneRole.mutateAsync(role));
                }}
              >
                <SelectTrigger className="h-8 w-[220px]" aria-label="Company access"><SelectValue /></SelectTrigger>
                <SelectContent className="z-[110]">
                  {(Object.keys(EVERYONE_LABEL) as EveryoneRole[]).map((role) => <SelectItem key={role} value={role}>{EVERYONE_LABEL[role]}</SelectItem>)}
                </SelectContent>
              </Select>
            ) : <span className="text-[12px] text-muted-foreground">{EVERYONE_LABEL[everyone]}</span>}
          </div>
          {target.drive_id ? (
            <p className="flex items-start gap-2 text-[12px] text-muted-foreground">
              <HardDrive className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>In the drive <span className="font-medium text-foreground">{target.drive_name ?? 'a drive'}</span>: its viewers can view, its editors can edit and manage.</span>
            </p>
          ) : null}
          <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
            <Users className="h-4 w-4 shrink-0" aria-hidden />
            Your access: {ROLE_LABEL[target.my_role]}
          </p>
        </div>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ version history

export function HistoryDialog({ docId, title, open, onOpenChange, canRestore, onRestored }: {
  docId: string;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canRestore: boolean;
  onRestored: (newDocId?: string) => void;
}) {
  const versions = useOfficeVersions(docId, open);
  const directory = useDirectory();
  const [busy, setBusy] = useState<number | null>(null);

  const restore = async (id: number) => {
    const ok = await confirmDialog({
      title: 'Restore this version?',
      description: 'The document goes back to this version for everyone. What it says now is kept in the history, so you can undo this.',
      confirmLabel: 'Restore',
    });
    if (!ok) return;
    setBusy(id);
    try {
      await officeApi.restoreVersion(docId, id);
      toast.success('Version restored');
      onOpenChange(false);
      onRestored();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Restoring didn\'t work');
    } finally {
      setBusy(null);
    }
  };
  const copy = async (id: number, savedAt: string) => {
    setBusy(id);
    try {
      const newId = await officeApi.copy(docId, `${title} (${new Date(savedAt).toLocaleDateString()})`, id);
      toast.success('Copy made');
      onOpenChange(false);
      onRestored(newId);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Copying didn\'t work');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Version history</DialogTitle>
          <DialogDescription>Flow keeps an earlier version every ten minutes of editing, and whenever someone else starts editing. The newest 100 are kept.</DialogDescription>
        </DialogHeader>
        {versions.isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : (versions.data ?? []).length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center text-[13px] text-muted-foreground">
            <History className="h-6 w-6" aria-hidden />
            No earlier versions yet.
          </div>
        ) : (
          <ScrollArea className="max-h-80">
            <ul className="divide-y divide-border">
              {(versions.data ?? []).map((v) => (
                <li key={v.id} className="flex items-center gap-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium">{new Date(v.saved_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</p>
                    <p className="truncate text-[12px] text-muted-foreground">
                      {(v.saved_by && directory.byId.get(v.saved_by)?.full_name) || 'Someone'} · {relativeTime(v.saved_at)} · {formatBytes(v.size_bytes)}
                    </p>
                  </div>
                  <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void copy(v.id, v.saved_at)}>Make a copy</Button>
                  {canRestore ? (
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void restore(v.id)}>
                      {busy === v.id ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Restore
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </ScrollArea>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ------------------------------------------------------------------ filing into Drive

const NO_DRIVE = 'none';

export function MoveDialog({ target, open, onOpenChange, onMoved }: {
  target: { id: string; title: string; drive_id: string | null; folder_id: string | null; owner_id: string | null };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMoved?: () => void;
}) {
  const drives = useDrives();
  const editable = (drives.data ?? []).filter((d) => (d.my_role === 'editor' || d.my_role === 'manager'));
  const [driveId, setDriveId] = useState<string>(target.drive_id ?? NO_DRIVE);
  const [folderId, setFolderId] = useState<string>(target.folder_id ?? NO_DRIVE);
  // useFolders has no "off" switch; the nil id matches no drive.
  const folders = useFolders(driveId === NO_DRIVE ? '00000000-0000-0000-0000-000000000000' : driveId);
  const move = useOfficeMutation(() => officeApi.move(target.id, driveId === NO_DRIVE ? null : driveId, driveId === NO_DRIVE || folderId === NO_DRIVE ? null : folderId));
  useEffect(() => {
    if (open) { setDriveId(target.drive_id ?? NO_DRIVE); setFolderId(target.folder_id ?? NO_DRIVE); }
  }, [open, target.drive_id, target.folder_id]);

  const submit = async () => {
    try {
      await move.mutateAsync(undefined);
      toast.success(driveId === NO_DRIVE ? 'Taken out of the drive' : 'Filed in the drive');
      onOpenChange(false);
      onMoved?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Moving didn\'t work');
    }
  };

  const tree = driveId === NO_DRIVE ? [] : flattenFolders(folders.data ?? []);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>File in a drive</DialogTitle>
          <DialogDescription>
            In a drive, the document shows up in that folder in Drive. The drive's viewers can view it and its editors can edit and manage it, on top of the people you shared it with.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>Drive</Label>
            <Select value={driveId} onValueChange={(v) => { setDriveId(v); setFolderId(NO_DRIVE); }}>
              <SelectTrigger aria-label="Drive"><SelectValue /></SelectTrigger>
              <SelectContent className="z-[110]">
                <SelectItem value={NO_DRIVE} disabled={!target.owner_id}>Not in a drive (only people it's shared with)</SelectItem>
                {editable.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {driveId !== NO_DRIVE ? (
            <div className="space-y-1.5">
              <Label>Folder</Label>
              <Select value={folderId} onValueChange={setFolderId}>
                <SelectTrigger aria-label="Folder"><SelectValue /></SelectTrigger>
                <SelectContent className="z-[110]">
                  <SelectItem value={NO_DRIVE}>Top of the drive</SelectItem>
                  {tree.map(({ folder, depth }) => (
                    <SelectItem key={folder.id} value={folder.id}>
                      <span style={{ paddingLeft: depth * 12 }}>{folder.name}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {editable.length === 0 && !drives.isLoading ? (
            <p className="text-[12px] text-muted-foreground">You can only file documents in drives where you're an editor.</p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={move.isPending}>
            {move.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Move
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
