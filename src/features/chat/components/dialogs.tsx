import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Building2, Check, Hash, Lock, Minus, Search, Trash2, Users } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import {
  useAddMembers,
  useBrowseChannels,
  useCreateChannel,
  useDeleteChannel,
  useDirectory,
  useJoinChannel,
  useMessageSearch,
  useMyChannels,
  useOpenDm,
  useRenameChannel,
} from '../api';
import { RichText, channelLabel, dayLabel, isReadOnlyDm, timeLabel } from '../format';
import { PersonAvatar } from './PersonAvatar';
import { InJamMark } from '../presence';

function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/duplicate|unique/i.test(message)) return 'A channel with that name already exists.';
  return message;
}

// ---------------------------------------------------------------- people picker

export function PeoplePicker({
  selected,
  onChange,
  exclude = [],
  max,
}: {
  selected: string[];
  onChange: (ids: string[]) => void;
  exclude?: string[];
  max?: number;
}) {
  const { people, byId } = useDirectory();
  const [q, setQ] = useState('');
  const [department, setDepartment] = useState<string | null>(null);
  const available = useMemo(() => people.filter((p) => !exclude.includes(p.user_id)), [people, exclude]);
  // Departments of the people who can still be added, with how many of them there are.
  const departments = useMemo(() => {
    const all = new Map<string, { id: string; name: string; count: number }>();
    for (const person of available) {
      if (!person.department_id || !person.department) continue;
      const entry = all.get(person.department_id) ?? { id: person.department_id, name: person.department, count: 0 };
      entry.count += 1;
      all.set(person.department_id, entry);
    }
    return [...all.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [available]);
  const matching = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return available
      .filter((p) => !department || p.department_id === department)
      .filter((p) => !needle || p.full_name.toLowerCase().includes(needle) || p.email.toLowerCase().includes(needle) || p.department?.toLowerCase().includes(needle));
  }, [available, q, department]);
  const shown = matching.slice(0, 100);
  const room = max ? Math.max(0, max - selected.length) : Infinity;
  const unpicked = matching.filter((p) => !selected.includes(p.user_id));
  const allPicked = matching.length > 0 && unpicked.length === 0;
  const departmentName = departments.find((d) => d.id === department)?.name;

  const toggle = (id: string) => {
    if (selected.includes(id)) onChange(selected.filter((s) => s !== id));
    else if (!max || selected.length < max) onChange([...selected, id]);
  };
  const toggleAll = () => {
    if (allPicked) {
      const ids = new Set(matching.map((p) => p.user_id));
      onChange(selected.filter((id) => !ids.has(id)));
    } else onChange([...selected, ...unpicked.slice(0, room).map((p) => p.user_id)]);
  };

  return (
    <div className="space-y-2">
      {selected.length > 0 ? (
        <div className="flex max-h-24 flex-wrap items-center gap-1 overflow-y-auto">
          <span className="mr-1 text-[12px] font-medium text-muted-foreground">{selected.length} selected</span>
          {selected.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => toggle(id)}
              className="rounded-md bg-primary/10 px-2 py-0.5 text-[12px] font-medium text-primary hover:bg-primary/15"
              aria-label={`Remove ${byId.get(id)?.full_name ?? 'person'}`}
            >
              {byId.get(id)?.full_name ?? 'Unknown'} ×
            </button>
          ))}
          <button type="button" onClick={() => onChange([])} className="px-1 text-[12px] text-muted-foreground hover:text-foreground hover:underline">
            Clear
          </button>
        </div>
      ) : null}
      <div className="relative">
        <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people or departments" className="h-9 pl-8" aria-label="Search people" />
      </div>
      {departments.length > 0 ? (
        <div className="flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:thin]" role="radiogroup" aria-label="Department">
          {[{ id: null as string | null, name: 'Everyone', count: available.length }, ...departments].map((d) => (
            <button
              key={d.id ?? 'all'}
              type="button"
              role="radio"
              aria-checked={department === d.id}
              onClick={() => setDepartment(d.id)}
              className={cn(
                'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors',
                department === d.id ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {d.id ? <Building2 className="h-3 w-3" aria-hidden /> : <Users className="h-3 w-3" aria-hidden />}
              {d.name}
              <span className={cn('tabular-nums', department === d.id ? 'text-primary-foreground/75' : 'text-muted-foreground/70')}>{d.count}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="overflow-hidden rounded-md border border-border">
        {matching.length > 0 && (!max || max > 1) ? (
          <button
            type="button"
            onClick={toggleAll}
            disabled={!allPicked && room === 0}
            className="flex w-full items-center gap-2.5 border-b border-border bg-muted/40 px-2.5 py-2 text-left text-[13px] font-medium hover:bg-muted disabled:opacity-50"
          >
            <Tick on={allPicked} partial={!allPicked && matching.length !== unpicked.length} />
            {allPicked
              ? `Unselect ${departmentName ? `everyone in ${departmentName}` : 'all shown'}`
              : `Select ${departmentName ? `everyone in ${departmentName}` : q.trim() ? 'everyone shown' : 'everyone'} (${Math.min(unpicked.length, room)})`}
          </button>
        ) : null}
        <div className="max-h-64 overflow-y-auto">
          {shown.length === 0 ? (
            <p className="p-3 text-[13px] text-muted-foreground">No one matches.</p>
          ) : (
            shown.map((person) => {
              const active = selected.includes(person.user_id);
              return (
                <button
                  key={person.user_id}
                  type="button"
                  onClick={() => toggle(person.user_id)}
                  aria-pressed={active}
                  disabled={!active && room === 0}
                  className="flex w-full items-center gap-2.5 px-2.5 py-1.5 text-left hover:bg-muted/60 disabled:opacity-50"
                >
                  <Tick on={active} />
                  <PersonAvatar tinted person={person} className="h-6 w-6 rounded" presence />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-[13px] font-medium"><InJamMark userId={person.user_id} /><span className="truncate">{person.full_name}</span></span>
                    <span className="block truncate text-[11px] text-muted-foreground">{[person.designation, person.department].filter(Boolean).join(' · ') || person.email}</span>
                  </span>
                </button>
              );
            })
          )}
          {matching.length > shown.length ? <p className="px-2.5 py-2 text-[12px] text-muted-foreground">{matching.length - shown.length} more. Search to narrow it down, or select everyone above.</p> : null}
        </div>
      </div>
    </div>
  );
}

/** A checkbox look, for rows that are buttons. */
function Tick({ on, partial }: { on: boolean; partial?: boolean }) {
  return (
    <span aria-hidden className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors', on || partial ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background')}>
      {on ? <Check className="h-3 w-3" strokeWidth={3} /> : partial ? <Minus className="h-3 w-3" strokeWidth={3} /> : null}
    </span>
  );
}

// ---------------------------------------------------------------- new / rename channel

export function channelSlug(name: string) {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-_]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export function NewChannelDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const create = useCreateChannel();
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [isPrivate, setIsPrivate] = useState(false);
  const [members, setMembers] = useState<string[]>([]);

  const slug = channelSlug(name);

  const reset = () => {
    setName('');
    setTopic('');
    setIsPrivate(false);
    setMembers([]);
  };

  const submit = async () => {
    if (!slug) return;
    try {
      const id = await create.mutateAsync({ name: slug, topic: topic.trim(), kind: isPrivate ? 'private' : 'public', memberIds: members });
      onOpenChange(false);
      reset();
      navigate(`/chat/${id}`);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => (onOpenChange(o), !o && reset())}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>Create a channel</DialogTitle>
          <DialogDescription>Channels are where a team talks about a topic. Keep names short and lowercase.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="channel-name">Name</Label>
            <div className="relative">
              {isPrivate ? (
                <Lock className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              ) : (
                <Hash className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              )}
              <Input id="channel-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. marketing" className="pl-8" />
            </div>
            {name && slug !== name ? <p className="text-[12px] text-muted-foreground">Will be created as #{slug}</p> : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="channel-topic">
              Topic <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input id="channel-topic" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="What is this channel about?" />
          </div>
          <div className="flex items-center justify-between rounded-md border border-border p-3">
            <div>
              <Label htmlFor="channel-private" className="text-[13px]">
                Make private
              </Label>
              <p className="text-[12px] text-muted-foreground">{isPrivate ? 'Only invited people can see or join it.' : 'Everyone in the company is added to a public channel.'}</p>
            </div>
            <Switch id="channel-private" checked={isPrivate} onCheckedChange={setIsPrivate} />
          </div>
          {isPrivate ? (
            <div className="space-y-1.5">
              <Label>Add people</Label>
              <PeoplePicker selected={members} onChange={setMembers} exclude={user ? [user.id] : []} />
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!slug || create.isPending}>
              {create.isPending ? 'Creating…' : 'Create channel'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RenameChannelDialog({
  channelId,
  currentName,
  isPrivate,
  open,
  onOpenChange,
}: {
  channelId: string;
  currentName: string;
  isPrivate: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const rename = useRenameChannel();
  const [name, setName] = useState(currentName);

  useEffect(() => {
    if (open) setName(currentName);
  }, [open, currentName]);

  const slug = channelSlug(name);
  const unchanged = !slug || slug === currentName;

  const submit = async () => {
    if (unchanged || rename.isPending) return;
    try {
      await rename.mutateAsync({ channelId, name: slug });
      toast.success(`Channel renamed to #${slug}`);
      onOpenChange(false);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Rename channel</DialogTitle>
          <DialogDescription>Keep channel names short and lowercase. Everyone in the channel sees the new name.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="rename-channel-name">Name</Label>
            <div className="relative">
              {isPrivate ? (
                <Lock className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              ) : (
                <Hash className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              )}
              <Input
                id="rename-channel-name"
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. marketing"
                className="pl-8"
              />
            </div>
            {name && slug && slug !== name ? <p className="text-[12px] text-muted-foreground">Will be saved as #{slug}</p> : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={unchanged || rename.isPending}>
              {rename.isPending ? 'Saving…' : 'Save name'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- delete channel

export function DeleteChannelDialog({
  channelId,
  name,
  open,
  onOpenChange,
  onDeleted,
}: {
  channelId: string;
  name: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  const remove = useDeleteChannel(() => onDeleted());
  const [typed, setTyped] = useState('');
  useEffect(() => {
    if (open) setTyped('');
  }, [open]);
  const confirmed = typed.trim().replace(/^#/, '').toLowerCase() === name.toLowerCase();

  const submit = async () => {
    if (!confirmed || remove.isPending) return;
    try {
      await remove.mutateAsync(channelId);
      toast.success(`#${name} was deleted`);
      onOpenChange(false);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Trash2 className="h-4 w-4 text-destructive" /> Delete #{name}?</DialogTitle>
          <DialogDescription>
            The channel disappears for everyone, with all its messages, threads, files, pins and tabs. This can't be undone.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="delete-channel-name">
              Type <span className="font-semibold">{name}</span> to confirm
            </Label>
            <Input id="delete-channel-name" autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={name} />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={!confirmed || remove.isPending}>
              {remove.isPending ? 'Deleting…' : 'Delete channel'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- browse

export function BrowseChannelsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const { data = [], isLoading } = useBrowseChannels(open);
  const join = useJoinChannel();
  const [q, setQ] = useState('');
  const filtered = data.filter((c) => !q || c.name.includes(q.toLowerCase()) || c.topic?.toLowerCase().includes(q.toLowerCase()));

  const go = (id: string) => {
    onOpenChange(false);
    navigate(`/chat/${id}`);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Browse channels</DialogTitle>
          <DialogDescription>Public channels anyone in the company can join.</DialogDescription>
        </DialogHeader>
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search channels" aria-label="Search channels" />
        <div className="max-h-[50vh] divide-y divide-border overflow-y-auto rounded-md border border-border">
          {isLoading ? (
            <p className="p-3 text-[13px] text-muted-foreground">Loading…</p>
          ) : filtered.length === 0 ? (
            <p className="p-3 text-[13px] text-muted-foreground">No channels found.</p>
          ) : (
            filtered.map((channel) => (
              <div key={channel.id} className="flex items-center gap-3 px-3 py-2.5">
                <button type="button" onClick={() => go(channel.id)} className="min-w-0 flex-1 text-left">
                  <span className="flex items-center gap-1 text-[13px] font-medium">
                    <Hash className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                    {channel.name}
                  </span>
                  <span className="block truncate text-[12px] text-muted-foreground">
                    {channel.member_count} {channel.member_count === 1 ? 'member' : 'members'}
                    {channel.topic ? ` · ${channel.topic}` : ''}
                  </span>
                </button>
                {channel.is_member ? (
                  <span className="text-[12px] text-muted-foreground">Joined</span>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7"
                    disabled={join.isPending}
                    onClick={async () => {
                      try {
                        await join.mutateAsync(channel.id);
                        go(channel.id);
                      } catch (error) {
                        toast.error(errorText(error));
                      }
                    }}
                  >
                    Join
                  </Button>
                )}
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- new DM

export function NewDmDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const openDm = useOpenDm();
  const [selected, setSelected] = useState<string[]>([]);

  const submit = async () => {
    try {
      const id = await openDm.mutateAsync(selected);
      onOpenChange(false);
      setSelected([]);
      navigate(`/chat/${id}`);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => (onOpenChange(o), !o && setSelected([]))}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>New message</DialogTitle>
          <DialogDescription>Start a direct conversation with up to 8 people, or choose nobody to message yourself.</DialogDescription>
        </DialogHeader>
        <PeoplePicker selected={selected} onChange={setSelected} exclude={user ? [user.id] : []} max={8} />
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={openDm.isPending} onClick={() => void submit()}>
            {selected.length === 0 ? 'Message yourself' : 'Open conversation'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- add members

export function AddMembersDialog({
  channelId,
  existing,
  open,
  onOpenChange,
}: {
  channelId: string;
  existing: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const add = useAddMembers();
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <Dialog open={open} onOpenChange={(o) => (onOpenChange(o), !o && setSelected([]))}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>Add people</DialogTitle>
          <DialogDescription>Pick people one by one, or a whole department at once. They will see the channel's full history.</DialogDescription>
        </DialogHeader>
        <PeoplePicker selected={selected} onChange={setSelected} exclude={existing} />
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={selected.length === 0 || add.isPending}
            onClick={async () => {
              try {
                await add.mutateAsync({ channelId, userIds: selected });
                toast.success(selected.length === 1 ? 'Added 1 person' : `Added ${selected.length} people`);
                setSelected([]);
                onOpenChange(false);
              } catch (error) {
                toast.error(errorText(error));
              }
            }}
          >
            {selected.length > 1 ? `Add ${selected.length} people` : 'Add'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- search

export function SearchMessagesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { byId } = useDirectory();
  const { data: channels = [] } = useMyChannels();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const { data = [], isFetching } = useMessageSearch(debounced);
  const conversationMatches = useMemo(() => {
    const needle = debounced.trim().toLocaleLowerCase();
    if (needle.length < 2) return [];
    return channels.filter((channel) => channel.kind === 'dm' &&
      channelLabel(channel, byId, user?.id).toLocaleLowerCase().includes(needle)
    ).slice(0, 20);
  }, [channels, byId, user?.id, debounced]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[15%] translate-y-0 gap-0 p-0 sm:max-w-[600px]">
        <DialogTitle className="sr-only">Search messages</DialogTitle>
        <DialogDescription className="sr-only">Search every channel and conversation you can read.</DialogDescription>
        <div className="relative border-b border-border">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search messages or people"
            aria-label="Search messages or people"
            className="h-12 w-full bg-transparent pl-10 pr-4 text-[14px] outline-none placeholder:text-muted-foreground"
          />
        </div>
        <div className="max-h-[55vh] overflow-y-auto p-1.5">
          {conversationMatches.length > 0 ? (
            <div className="mb-2">
              <p className="px-2.5 py-1.5 text-[12px] font-medium text-muted-foreground">Conversations</p>
              {conversationMatches.map((channel) => {
                const label = channelLabel(channel, byId, user?.id);
                const others = (channel.dm_user_ids ?? []).filter((id) => id !== user?.id);
                return (
                  <button
                    key={channel.id}
                    type="button"
                    onClick={() => { onOpenChange(false); navigate(`/chat/${channel.id}`); }}
                    className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-muted/60"
                  >
                    {others.length === 1
                      ? <PersonAvatar tinted person={byId.get(others[0])} className="h-7 w-7 rounded" />
                      : <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-muted"><Users className="h-4 w-4 text-muted-foreground" /></span>}
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{label}</span>
                    {isReadOnlyDm(channel, byId, user?.id) ? <span className="shrink-0 text-[11px] text-muted-foreground">Read-only</span> : null}
                  </button>
                );
              })}
            </div>
          ) : null}
          {debounced.trim().length < 2 ? (
            <p className="px-3 py-6 text-center text-[13px] text-muted-foreground">Type at least two characters.</p>
          ) : isFetching && data.length === 0 && conversationMatches.length === 0 ? (
            <p className="px-3 py-6 text-center text-[13px] text-muted-foreground">Searching…</p>
          ) : data.length === 0 && conversationMatches.length === 0 ? (
            <p className="px-3 py-6 text-center text-[13px] text-muted-foreground">No messages found.</p>
          ) : data.length > 0 ? (
            <>
              <p className="px-2.5 py-1.5 text-[12px] font-medium text-muted-foreground">Messages</p>
              {data.map((hit) => {
                const author = hit.user_id ? byId.get(hit.user_id) : undefined;
                const where = hit.channel_kind === 'dm' ? 'Direct message' : `#${hit.channel_name}`;
                return (
                  <button
                    key={hit.id}
                    type="button"
                    onClick={() => {
                      onOpenChange(false);
                      navigate(
                        hit.parent_id ? `/chat/${hit.channel_id}?thread=${hit.parent_id}#m-${hit.id}` : `/chat/${hit.channel_id}#m-${hit.id}`,
                      );
                    }}
                    className={cn('flex w-full gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-muted/60')}
                  >
                    <PersonAvatar tinted person={author} className="h-7 w-7" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2 text-[12px]">
                        <span className="font-semibold">{author?.full_name ?? 'Someone'}</span>
                        <span className="text-muted-foreground">
                          {where} · {dayLabel(hit.created_at)} {timeLabel(hit.created_at)}
                        </span>
                      </span>
                      <span className="line-clamp-2 text-[13px] text-foreground/90">
                        <RichText body={hit.body} byId={byId} meId={user?.id} />
                      </span>
                    </span>
                  </button>
                );
              })}
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}


// ---------------------------------------------------------------- host

export type ChatDialog = 'new-channel' | 'browse' | 'new-dm' | 'search';
const EVENT = 'flow:chat-dialog';

/** Open a chat dialog from anywhere (sidebar lives outside the chat route). */
export function openChatDialog(dialog: ChatDialog) {
  window.dispatchEvent(new CustomEvent<ChatDialog>(EVENT, { detail: dialog }));
}

export function ChatDialogsHost() {
  const [open, setOpen] = useState<ChatDialog | null>(null);
  useEffect(() => {
    const onOpen = (e: Event) => setOpen((e as CustomEvent<ChatDialog>).detail);
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
  }, []);
  const props = (d: ChatDialog) => ({ open: open === d, onOpenChange: (o: boolean) => setOpen(o ? d : null) });
  return (
    <>
      <NewChannelDialog {...props('new-channel')} />
      <BrowseChannelsDialog {...props('browse')} />
      <NewDmDialog {...props('new-dm')} />
      <SearchMessagesDialog {...props('search')} />
    </>
  );
}
