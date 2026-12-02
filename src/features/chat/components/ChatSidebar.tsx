import { useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { ActivityIcon } from './ActivityIcon';
import { Bookmark, ChevronDown, Compass, Hash, Lock, PencilLine, Plus, Search, SquarePen, UserX } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { useDirectory, useMyChannels, useOpenDm } from '../api';
import { activityLabel, activityPriority } from '../activity-format';
import { useChatActivities, type ChatActivity } from '../useChatSocket';
import { channelLabel, isReadOnlyDm } from '../format';
import type { ChannelSummary } from '../types';
import { ChatRowMenu } from './ChatRowMenu';
import { openChatDialog } from './dialogs';
import { PersonAvatar } from './PersonAvatar';
import { InJamMark, StatusEmoji, useInJam } from '../presence';
import { SavedMessagesDialog } from './MessageToolsDialogs';
import { useDraftChannelIds } from '../drafts';

export default function ChatSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const { data: channels = [], isLoading } = useMyChannels();
  const { byId, isLoading: directoryLoading } = useDirectory();
  const activities = useChatActivities();
  const draftIds = useDraftChannelIds(user?.id);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [showAllDms, setShowAllDms] = useState(false);
  const [savedOpen, setSavedOpen] = useState(false);
  const isAdmin = user?.accessRole === 'admin';

  const activityByChannel = useMemo(() => {
    const result = new Map<string, ChatActivity>();
    for (const activity of activities) {
      const current = result.get(activity.channelId);
      if (!current || activityPriority(activity.kind) > activityPriority(current.kind)) result.set(activity.channelId, activity);
    }
    return result;
  }, [activities]);

  const { starred, rooms, dms } = useMemo(() => {
    const byName = (a: ChannelSummary, b: ChannelSummary) => (a.name ?? '').localeCompare(b.name ?? '');
    const byRecent = (a: ChannelSummary, b: ChannelSummary) => (b.last_message_at ?? '').localeCompare(a.last_message_at ?? '');
    const listed = channels.filter((c) => !c.hidden);
    return {
      starred: listed.filter((c) => c.starred).sort(byName),
      rooms: listed.filter((c) => !c.starred && c.kind !== 'dm').sort(byName),
      // Yourself is shown on its own, first.
      dms: listed.filter((c) => !c.starred && c.kind === 'dm' && (c.dm_user_ids ?? []).length > 0).sort(byRecent),
    };
  }, [channels]);

  const visibleStarred = useMemo(() => starred.filter((channel) =>
    channel.kind !== 'dm' || isAdmin || !isReadOnlyDm(channel, byId, user?.id)
  ), [starred, isAdmin, byId, user?.id]);
  const visibleDms = useMemo(() => dms.filter((channel) =>
    isAdmin || !isReadOnlyDm(channel, byId, user?.id)
  ), [dms, isAdmin, byId, user?.id]);
  const displayedDms = showAllDms ? visibleDms : visibleDms.slice(0, 8);
  // The conversation with yourself is always first, even before it exists.
  const selfDm = channels.find((c) => c.kind === 'dm' && (c.dm_user_ids ?? []).length === 0);
  const openDm = useOpenDm();
  const navigate = useNavigate();
  const me = user ? byId.get(user.id) : undefined;
  const openSelf = async () => {
    try {
      const id = await openDm.mutateAsync([]);
      onNavigate?.();
      navigate(`/chat/${id}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not open your notes');
    }
  };

  // The sidebar lives in the shell, outside the /chat/:channelId route.
  const activeId = pathname.split('/')[2];

  const section = (id: string, label: string, items: ChannelSummary[], action?: ReactNode, footer?: ReactNode, first?: ReactNode) => (
    <div className="mt-4 min-w-0">
      <div className="group flex h-7 min-w-0 items-center px-2">
        <button
          type="button"
          onClick={() => setCollapsed((c) => ({ ...c, [id]: !c[id] }))}
          aria-expanded={!collapsed[id]}
          className="flex items-center gap-1 rounded text-[12px] font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDown className={cn('h-3 w-3 transition-transform', collapsed[id] && '-rotate-90')} aria-hidden />
          {label}
        </button>
        <div className="ml-auto shrink-0">{action}</div>
      </div>
      {!collapsed[id] ? (
        <ul className="space-y-px">
          {first ? <li className="group/row relative">{first}</li> : null}
          {items.map((channel) => (
            <li key={channel.id} className="group/row relative">
              <ChannelRow channel={channel} active={channel.id === activeId} label={channelLabel(channel, byId, user?.id)} activity={activityByChannel.get(channel.id)} inactive={isAdmin && isReadOnlyDm(channel, byId, user?.id)} hasDraft={draftIds.has(channel.id)} onNavigate={onNavigate} />
              <ChatRowMenu channel={channel} label={channelLabel(channel, byId, user?.id)} active={channel.id === activeId} />
            </li>
          ))}
        </ul>
      ) : null}
      {!collapsed[id] ? footer : null}
    </div>
  );

  return (
    <nav aria-label="Channels" className="w-full min-w-0 overflow-hidden pl-2 pr-3 pb-4 pt-2">
      {savedOpen ? <SavedMessagesDialog onClose={() => setSavedOpen(false)} /> : null}
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          onClick={() => openChatDialog('search')}
          aria-label="Search messages"
          className="flex h-8 min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md border border-sidebar-border bg-background px-2 text-[13px] text-muted-foreground hover:text-foreground"
        >
          <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="truncate whitespace-nowrap">Search messages</span>
        </button>
        <button
          type="button"
          onClick={() => openChatDialog('new-dm')}
          aria-label="New message"
          title="New message"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-sidebar-border bg-background text-muted-foreground hover:text-foreground"
        >
          <SquarePen className="h-3.5 w-3.5" />
        </button>
      </div>
      <button type="button" onClick={() => setSavedOpen(true)} className="mt-2 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-sidebar-foreground hover:bg-sidebar-accent/60"><Bookmark className="h-4 w-4 text-muted-foreground" />Saved messages</button>

      {isLoading || directoryLoading ? (
        <div className="mt-4 space-y-2 px-2" aria-busy="true">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-4 animate-pulse rounded bg-muted" style={{ width: `${60 + ((i * 13) % 35)}%` }} />
          ))}
        </div>
      ) : (
        <>
          {visibleStarred.length > 0 ? section('starred', 'Starred', visibleStarred) : null}
          {section(
            'channels',
            'Channels',
            rooms,
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Add channel"
                  className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem onSelect={() => openChatDialog('new-channel')}>
                  <Plus className="mr-2 h-4 w-4" /> Create channel
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openChatDialog('browse')}>
                  <Compass className="mr-2 h-4 w-4" /> Browse channels
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>,
          )}
          {section(
            'dms',
            'Direct messages',
            displayedDms,
            <button
              type="button"
              aria-label="New direct message"
              onClick={() => openChatDialog('new-dm')}
              className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>,
            visibleDms.length > 8 ? (
              <button
                type="button"
                onClick={() => setShowAllDms((value) => !value)}
                aria-expanded={showAllDms}
                className="mt-1 flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-[12px] font-medium text-primary hover:bg-sidebar-accent/60"
              >
                <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', showAllDms && 'rotate-180')} aria-hidden />
                {showAllDms ? 'Show fewer' : `Load more (${visibleDms.length - 8})`}
              </button>
            ) : null,
            selfDm?.starred ? null : selfDm ? (
              <>
                <ChannelRow channel={selfDm} active={selfDm.id === activeId} label={channelLabel(selfDm, byId, user?.id)} activity={undefined} hasDraft={draftIds.has(selfDm.id)} onNavigate={onNavigate} />
                <ChatRowMenu channel={selfDm} label={channelLabel(selfDm, byId, user?.id)} active={selfDm.id === activeId} />
              </>
            ) : (
              <button
                type="button"
                onClick={() => void openSelf()}
                disabled={openDm.isPending}
                title="Notes, drafts and files only you can see"
                className="flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-sidebar-foreground transition-colors hover:bg-sidebar-accent/60 disabled:opacity-60"
              >
                <PersonAvatar tinted person={me} className="h-5 w-5 rounded" />
                <span className="truncate">{me?.full_name ?? 'You'} <span className="text-muted-foreground">(you)</span></span>
              </button>
            ),
          )}
          {visibleDms.length === 0 && !collapsed.dms ? (
            <button
              type="button"
              onClick={() => openChatDialog('new-dm')}
              className="mt-0.5 h-8 w-full rounded-md px-2 text-left text-[13px] text-muted-foreground hover:bg-sidebar-accent/60"
            >
              Message a teammate…
            </button>
          ) : null}
        </>
      )}
    </nav>
  );
}

function ChannelRow({
  channel,
  active,
  label,
  activity,
  inactive,
  hasDraft,
  onNavigate,
}: {
  channel: ChannelSummary;
  active: boolean;
  label: string;
  activity?: ChatActivity;
  inactive?: boolean;
  /** A half-written message is saved in this conversation. */
  hasDraft?: boolean;
  onNavigate?: () => void;
}) {
  const { user } = useAuth();
  const { byId } = useDirectory();
  const unread = channel.unread_count > 0 && !active;
  const otherIds = (channel.dm_user_ids ?? []).filter((id) => id !== user?.id);
  const person = channel.kind === 'dm' && otherIds.length === 1 && !inactive ? otherIds[0] : null;
  const inJam = useInJam(person);
  const activityText = activity ? `${activity.parentId ? 'In a thread: ' : ''}${activityLabel(activity, byId)}` : null;
  const self = channel.kind === 'dm' && otherIds.length === 0;

  return (
    <Link
      to={`/chat/${channel.id}`}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      aria-label={`${label}${inactive ? ', deactivated' : ''}${inJam ? ', in a Jam' : ''}${hasDraft ? ', has a draft' : ''}${activityText ? `. ${activityText}` : ''}`}
      title={label}
      className={cn(
        'flex min-h-8 min-w-0 max-w-full items-center gap-2 overflow-hidden rounded-md px-2 py-1 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        active ? 'sidebar-item-active' : 'text-sidebar-foreground hover:bg-sidebar-accent/60',
        // Room for the options button, which takes the badge's place on hover and sits beside it on touch.
        'group-hover/row:pr-8 group-focus-within/row:pr-8 group-has-[[data-state=open]]/row:pr-8 [@media(hover:none)]:!pr-10',
        channel.muted && !active && 'opacity-60',
      )}
    >
      {channel.kind === 'dm' ? (
        otherIds.length === 1 || self ? (
          <PersonAvatar tinted person={byId.get(self ? user?.id ?? '' : otherIds[0])} className="h-5 w-5 rounded" presence={!inactive && !self} />
        ) : (
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-sidebar-accent text-[11px] font-medium tabular-nums text-muted-foreground" aria-hidden="true">
            {otherIds.length}
          </span>
        )
      ) : channel.kind === 'private' ? (
        <Lock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      ) : (
        <Hash className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      )}
      <span className="min-w-0 flex-1 overflow-hidden">
        <span className={cn('flex min-w-0 items-center gap-1.5', unread && 'font-semibold text-foreground')}><InJamMark userId={person} /><span className="truncate">{label}</span>{hasDraft ? <PencilLine className="h-3 w-3 shrink-0 text-primary/80" aria-hidden /> : null}{person ? <StatusEmoji userId={person} className="text-[12px]" /> : null}{activity ? <ActivityIcon kind={activity.kind} className="ml-0.5" /> : null}</span>
      </span>
      {inactive ? <UserX className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden="true" /> : null}
      {channel.mention_count > 0 && !active ? (
        <span className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
          {channel.mention_count > 9 ? '9+' : channel.mention_count}
        </span>
      ) : unread && channel.kind === 'dm' ? (
        <span className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
          {channel.unread_count > 9 ? '9+' : channel.unread_count}
        </span>
      ) : null}
    </Link>
  );
}
