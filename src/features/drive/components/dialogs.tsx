import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, Copy, Folder, HardDrive, KeyRound, Link2Off, Trash2 } from 'lucide-react';
import { format, formatDistanceToNowStrict, parseISO } from 'date-fns';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { usePermissions } from '@/hooks/usePermissions';
import { useDirectory } from '@/features/chat/api';
import { PeoplePicker } from '@/features/chat/components/dialogs';
import { PersonAvatar } from '@/features/chat/components/PersonAvatar';
import { useCreateDrive, useDriveMutations, useDrivePasswordMutations, useItemMutations, useMembers, useShareMutations, useShares } from '../api';
import { DEFAULT_ROLE_LABEL, ROLE_LABEL, flattenFolders } from '../lib';
import type { DefaultRole, Drive, DriveFile, DriveFolder, DriveRole, ItemKind } from '../types';

export function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/row-level security|permission denied/i.test(message)) return "You don't have permission to do that.";
  return message;
}
const onError = (error: unknown) => toast.error(errorText(error));

function RoleSelect({ value, onChange, label }: { value: DriveRole; onChange: (role: DriveRole) => void; label: string }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as DriveRole)}>
      <SelectTrigger className="h-8 w-28" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {(Object.keys(ROLE_LABEL) as DriveRole[]).map((r) => (
          <SelectItem key={r} value={r}>
            {ROLE_LABEL[r]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// ---------------------------------------------------------------- name prompt (new folder, rename)

export function NameDialog({
  title,
  description,
  initial = '',
  action,
  onSubmit,
  onClose,
}: {
  title: string;
  description: string;
  initial?: string;
  action: string;
  onSubmit: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [pending, setPending] = useState(false);
  const trimmed = name.trim();
  const invalid = /[/\\]/.test(trimmed);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!trimmed || invalid || pending) return;
    if (trimmed === initial) return onClose();
    setPending(true);
    try {
      await onSubmit(trimmed);
      onClose();
    } catch (error) {
      onError(error);
      setPending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="drive-item-name">Name</Label>
            <Input
              id="drive-item-name"
              autoFocus
              value={name}
              maxLength={255}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={invalid}
              onFocus={(e) => {
                // Select the name but not the extension.
                const dot = e.target.value.lastIndexOf('.');
                e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length);
              }}
            />
            {invalid ? <p className="text-[12px] text-destructive">Names can't contain slashes.</p> : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!trimmed || invalid || pending}>
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- confirm

export function ConfirmDialog({
  title,
  children,
  action,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  action: string;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [pending, setPending] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle className="break-words">{title}</DialogTitle>
          <DialogDescription>{children}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={pending}
            onClick={async () => {
              setPending(true);
              try {
                await onConfirm();
                onClose();
              } catch (error) {
                onError(error);
                setPending(false);
              }
            }}
          >
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- move

export function MoveDialog({
  driveId,
  driveName,
  folders,
  item,
  onClose,
}: {
  driveId: string;
  driveName: string;
  folders: DriveFolder[];
  item: { kind: ItemKind; id: string; name: string; parentId: string | null };
  onClose: () => void;
}) {
  const { move } = useItemMutations(driveId);
  const [target, setTarget] = useState<string | null>(item.parentId);
  const rows = flattenFolders(folders, item.kind === 'folder' ? item.id : undefined);

  const option = (id: string | null, label: string, depth: number) => (
    <li key={id ?? 'root'}>
      <button
        type="button"
        role="radio"
        aria-checked={target === id}
        onClick={() => setTarget(id)}
        style={{ paddingLeft: 10 + depth * 16 }}
        className={cn('flex w-full items-center gap-2 py-1.5 pr-2.5 text-left text-[13px]', target === id ? 'bg-primary/10 text-primary' : 'hover:bg-muted/60')}
      >
        {id ? <Folder className="h-4 w-4 shrink-0" aria-hidden /> : <HardDrive className="h-4 w-4 shrink-0" aria-hidden />}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {target === id ? <Check className="h-4 w-4 shrink-0" aria-hidden /> : null}
      </button>
    </li>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="break-words">Move {item.name}</DialogTitle>
          <DialogDescription>Choose a folder in {driveName}.</DialogDescription>
        </DialogHeader>
        <ul role="radiogroup" aria-label="Destination" className="max-h-72 overflow-y-auto rounded-md border border-border">
          {option(null, driveName, 0)}
          {rows.map(({ folder, depth }) => option(folder.id, folder.name, depth + 1))}
        </ul>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={target === item.parentId || move.isPending}
            onClick={() => move.mutate({ kind: item.kind, id: item.id, folderId: target }, { onSuccess: onClose, onError })}
          >
            Move here
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- share links

const EXPIRY_OPTIONS = [
  { value: '1', label: '1 day' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: 'never', label: 'Never expires' },
];

export function ShareDialog({ file, onClose }: { file: Pick<DriveFile, 'id' | 'name'>; onClose: () => void }) {
  const { data: shares = [] } = useShares(file.id);
  const { create, revoke } = useShareMutations(file.id);
  const { byId } = useDirectory();
  const [expiry, setExpiry] = useState('7');
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const now = Date.now();
  const active = shares.filter((s) => !s.revoked_at && (!s.expires_at || parseISO(s.expires_at).getTime() > now));

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Copy the link by selecting it.');
    }
  };

  const createLink = () => {
    const expiresAt = expiry === 'never' ? null : new Date(Date.now() + Number(expiry) * 86_400_000).toISOString();
    create.mutate(expiresAt, {
      onError,
      onSuccess: (token) => {
        const url = `${window.location.origin}/share/${token}`;
        setLink(url);
        void copy(url);
      },
    });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle className="break-words">Share {file.name}</DialogTitle>
          <DialogDescription>Anyone with the link can download this file without signing in.</DialogDescription>
        </DialogHeader>
        <div className="flex items-end gap-2">
          <div className="flex-1 space-y-1.5">
            <Label>Link expires</Label>
            <Select value={expiry} onValueChange={setExpiry}>
              <SelectTrigger className="h-9" aria-label="Link expires">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXPIRY_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button size="sm" className="h-9" disabled={create.isPending} onClick={createLink}>
            Create link
          </Button>
        </div>
        {link ? (
          <div className="space-y-1.5">
            <div className="flex gap-2">
              <Input readOnly value={link} aria-label="Share link" onFocus={(e) => e.target.select()} className="font-mono text-[12px]" />
              <Button variant="outline" size="sm" className="h-10 gap-1.5" onClick={() => void copy(link)}>
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <p className="text-[12px] text-muted-foreground">Save it now. For security it can't be shown again.</p>
          </div>
        ) : null}
        {active.length > 0 ? (
          <div className="space-y-1.5">
            <p className="text-[13px] font-medium">Active links</p>
            <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border">
              {active.map((s) => (
                <li key={s.id} className="flex items-center gap-2 px-3 py-2">
                  <span className="min-w-0 flex-1 text-[12px]">
                    <span className="block truncate">
                      {byId.get(s.created_by ?? '')?.full_name ?? 'Former member'}, {format(parseISO(s.created_at), 'd MMM yyyy')}
                    </span>
                    <span className="block text-muted-foreground">
                      {s.expires_at ? `Expires in ${formatDistanceToNowStrict(parseISO(s.expires_at))}` : 'Never expires'} · {s.download_count}{' '}
                      {s.download_count === 1 ? 'download' : 'downloads'}
                    </span>
                  </span>
                  <Button variant="ghost" size="sm" className="gap-1.5 text-destructive" onClick={() => revoke.mutate(s.id, { onError })}>
                    <Link2Off className="h-4 w-4" /> Revoke
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- new drive

export function NewDriveDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const create = useCreateDrive();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [role, setRole] = useState<DriveRole>('editor');

  useEffect(() => {
    if (open) return;
    setName('');
    setDescription('');
    setMembers([]);
    setRole('editor');
  }, [open]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || create.isPending) return;
    try {
      const id = await create.mutateAsync({ name: name.trim(), description: description.trim(), members, role });
      onOpenChange(false);
      navigate(`/drive/${id}`);
    } catch (error) {
      onError(error);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>New team drive</DialogTitle>
          <DialogDescription>Only you, admins and the people you add can see it. You'll be its manager.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="drive-name">Name</Label>
            <Input id="drive-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Finance" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="drive-description">
              Description <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Textarea id="drive-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label>People</Label>
              <RoleSelect value={role} onChange={setRole} label="Role for added people" />
            </div>
            <PeoplePicker selected={members} onChange={setMembers} exclude={user ? [user.id] : []} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!name.trim() || create.isPending}>
              Create drive
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- settings and members

export function DriveSettingsDialog({ drive, onClose }: { drive: Drive; onClose: () => void }) {
  const { role } = usePermissions();
  const canSetPassword = role === 'admin' && Boolean(drive.department_id);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{drive.name}</DialogTitle>
          <DialogDescription>Drive settings and members</DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="members">
          <TabsList>
            <TabsTrigger value="members">Members</TabsTrigger>
            <TabsTrigger value="general">General</TabsTrigger>
            {canSetPassword ? <TabsTrigger value="security">Security</TabsTrigger> : null}
          </TabsList>
          <TabsContent value="members">
            <MembersTab drive={drive} />
          </TabsContent>
          <TabsContent value="general">
            <GeneralTab drive={drive} onClose={onClose} />
          </TabsContent>
          {canSetPassword ? (
            <TabsContent value="security">
              <SecurityTab drive={drive} />
            </TabsContent>
          ) : null}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function MembersTab({ drive }: { drive: Drive }) {
  const { user } = useAuth();
  const { byId } = useDirectory();
  const { data: members = [] } = useMembers(drive.id, true);
  const { update, addMembers, setRole, removeMember } = useDriveMutations(drive.id);
  const [selected, setSelected] = useState<string[]>([]);
  const [role, setNewRole] = useState<DriveRole>('editor');

  return (
    <div className="space-y-3 pt-2">
      <div className="space-y-1.5">
        <Label>General access</Label>
        <Select value={drive.default_role} onValueChange={(v) => update.mutate({ default_role: v as DefaultRole }, { onError })}>
          <SelectTrigger className="h-9" aria-label="General access">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(DEFAULT_ROLE_LABEL) as DefaultRole[]).map((r) => (
              <SelectItem key={r} value={r}>
                {DEFAULT_ROLE_LABEL[r]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-[12px] text-muted-foreground">
          "Everyone" means every active employee. The people below keep the role you give them here. Admins can always manage.
        </p>
      </div>
      {members.length > 0 ? (
        <ul className="max-h-56 divide-y divide-border overflow-y-auto rounded-md border border-border">
          {members.map((m) => {
            const person = byId.get(m.user_id);
            return (
              <li key={m.user_id} className="flex items-center gap-2.5 px-2.5 py-1.5">
                <PersonAvatar person={person} className="h-6 w-6 rounded" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">
                    {person?.full_name ?? 'Former member'}
                    {m.user_id === user?.id ? <span className="font-normal text-muted-foreground"> (you)</span> : null}
                  </span>
                  <span className="block truncate text-[11px] text-muted-foreground">{person?.designation ?? person?.email}</span>
                </span>
                <RoleSelect
                  value={m.role}
                  label={`Role for ${person?.full_name ?? 'member'}`}
                  onChange={(r) => setRole.mutate({ userId: m.user_id, role: r }, { onError })}
                />
                <button
                  type="button"
                  aria-label={`Remove ${person?.full_name ?? 'member'}`}
                  onClick={() => removeMember.mutate(m.user_id, { onError })}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="space-y-2 rounded-md border border-border p-3">
        <p className="text-[13px] font-medium">Add people</p>
        <PeoplePicker selected={selected} onChange={setSelected} exclude={members.map((m) => m.user_id)} />
        <div className="flex items-center justify-end gap-2">
          <RoleSelect value={role} onChange={setNewRole} label="Role for new members" />
          <Button
            size="sm"
            disabled={selected.length === 0 || addMembers.isPending}
            onClick={() => addMembers.mutate({ userIds: selected, role }, { onSuccess: () => setSelected([]), onError })}
          >
            Add {selected.length > 0 ? selected.length : ''}
          </Button>
        </div>
      </div>
      <p className="text-[12px] text-muted-foreground">
        Viewers read and download. Editors also upload, organize, share links and write notes. Managers also control members, settings and
        restoring.
      </p>
      {drive.department_id ? (
        <p className="rounded-md bg-muted/60 px-3 py-2 text-[12px] text-muted-foreground">
          Active people assigned to this department are editors automatically. Explicit roles above still override that default.
        </p>
      ) : null}
    </div>
  );
}

function GeneralTab({ drive, onClose }: { drive: Drive; onClose: () => void }) {
  const navigate = useNavigate();
  const { update, remove } = useDriveMutations(drive.id);
  const [name, setName] = useState(drive.name);
  const [description, setDescription] = useState(drive.description ?? '');
  const [confirming, setConfirming] = useState(false);

  return (
    <form
      className="space-y-4 pt-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        update.mutate({ name: name.trim(), description: description.trim() || null }, { onSuccess: onClose, onError });
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="drive-settings-name">Name</Label>
        <Input id="drive-settings-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} disabled={Boolean(drive.department_id)} />
        {drive.department_id ? <p className="text-[12px] text-muted-foreground">Rename the department to rename this drive.</p> : null}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="drive-settings-description">Description</Label>
        <Textarea id="drive-settings-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
      </div>
      <div className="flex justify-between gap-2">
        {drive.is_company || drive.department_id ? (
          <span />
        ) : (
          <Button type="button" variant="ghost" size="sm" className="text-destructive" onClick={() => setConfirming(true)}>
            Delete drive
          </Button>
        )}
        <Button type="submit" size="sm" disabled={!name.trim() || update.isPending}>
          Save
        </Button>
      </div>
      {confirming ? (
        <ConfirmDialog
          title={`Delete ${drive.name}?`}
          action="Delete drive"
          onClose={() => setConfirming(false)}
          onConfirm={async () => {
            await remove.mutateAsync();
            navigate('/drive');
          }}
        >
          Only an empty drive can be deleted. Its notes and member list are removed too. This can't be undone.
        </ConfirmDialog>
      ) : null}
    </form>
  );
}

function SecurityTab({ drive }: { drive: Drive }) {
  const { setPassword, removePassword } = useDrivePasswordMutations(drive.id);
  const [password, setPasswordValue] = useState('');
  const [confirm, setConfirm] = useState('');
  const [scope, setScope] = useState<'open' | 'edit'>(drive.password_scope ?? 'open');
  const hasPassword = Boolean(drive.password_scope);
  const mismatch = confirm.length > 0 && password !== confirm;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (password.length < 8 || password !== confirm || setPassword.isPending) return;
    setPassword.mutate(
      { password, scope },
      {
        onSuccess: () => {
          setPasswordValue('');
          setConfirm('');
          toast.success(hasPassword ? 'Drive password changed' : 'Drive password added');
        },
        onError,
      },
    );
  };

  return (
    <form className="space-y-4 pt-2" onSubmit={submit}>
      <div className="rounded-md border border-border bg-muted/30 p-3">
        <div className="flex items-center gap-2 text-[13px] font-medium"><KeyRound className="h-4 w-4 text-primary" aria-hidden />Department drive password</div>
        <p className="mt-1 text-[12px] text-muted-foreground">
          {hasPassword ? `A password currently protects ${drive.password_scope === 'open' ? 'opening this drive' : 'changes to this drive'}.` : 'No password is set. Department access still follows Flow permissions.'}
          {' '}Admins are never prompted.
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="drive-password-scope">Protect</Label>
        <Select value={scope} onValueChange={(value) => setScope(value as 'open' | 'edit')}>
          <SelectTrigger id="drive-password-scope" className="h-9"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="open">Opening and viewing</SelectItem>
            <SelectItem value="edit">Editing only</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="drive-password">{hasPassword ? 'New password' : 'Password'}</Label>
        <Input id="drive-password" type="password" autoComplete="new-password" value={password} onChange={(event) => setPasswordValue(event.target.value)} minLength={8} maxLength={128} />
        <p className="text-[12px] text-muted-foreground">8–128 characters. A successful entry lasts 8 hours.</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="drive-password-confirm">Confirm password</Label>
        <Input id="drive-password-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} maxLength={128} aria-invalid={mismatch} />
        {mismatch ? <p className="text-[12px] text-destructive">The passwords do not match.</p> : null}
      </div>
      <div className="flex items-center justify-between gap-2">
        {hasPassword ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive"
            disabled={removePassword.isPending}
            onClick={() =>
              removePassword.mutate(undefined, {
                onSuccess: () => {
                  setScope('open');
                  toast.success('Drive password removed');
                },
                onError,
              })
            }
          >
            Remove password
          </Button>
        ) : <span />}
        <Button type="submit" size="sm" disabled={password.length < 8 || password !== confirm || setPassword.isPending}>
          {hasPassword ? 'Change password' : 'Add password'}
        </Button>
      </div>
    </form>
  );
}
