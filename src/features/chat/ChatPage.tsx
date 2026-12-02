import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useNavigationType, useParams, useSearchParams } from 'react-router-dom';
import { Bell, BellOff, Hash, Headphones, Link2, Loader2, Lock, LogOut, Megaphone, MoreHorizontal, Pencil, Pin, Search, Star, Target, Trash2, UserPlus, UserX, Users } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import {
  useChannel,
  useChannelMembers,
  useDirectory,
  useJoinChannel,
  useLeaveChannel,
  useMarkRead,
  useMyChannels,
  useSendMessage,
  useSetChatHidden,
  useUpdateMembership,
  chatKeys,
} from './api';
import { channelLabel, isReadOnlyDm } from './format';
import { activityLabel, activityPriority } from './activity-format';
import type { ChannelSummary, ChatMessage } from './types';
import { useChatRealtime } from './useChatRealtime';
import { useChatActivities, useChatSocket, useTypingRoom } from './useChatSocket';
import { Composer, type ComposerHandle } from './components/Composer';
import { AddMembersDialog, ChatDialogsHost, DeleteChannelDialog, RenameChannelDialog, openChatDialog } from './components/dialogs';
import { ActivityIcon } from './components/ActivityIcon';
import { useSendWhenUploaded } from './components/OutgoingMessages';
import { onChannelRemoved } from './useChatSocket';
import { FileDropOverlay, useFileDropZone } from './components/FileDropOverlay';
import { MessageList } from './components/MessageList';
import { PersonAvatar } from './components/PersonAvatar';
import { ThreadPane } from './components/ThreadPane';
import { TypingIndicator } from './components/TypingIndicator';
import { ChannelResourceBar, ChannelResourceView } from './components/ChannelResources';
import { PinnedMessagesDialog } from './components/MessageToolsDialogs';
import { CreatePollDialog } from './components/CreatePollDialog';
import { invitedRoom } from './jam-invite';
import { InJamMark, PRESENCE_LABEL, PresenceDot, StatusEmoji, statusTitle, untilLabel, usePresence, useStatus } from './presence';
import { useJamStatus } from './jam-api';
import { startJam, useJam } from './jam-store';
import { useDriveStatus } from '@/features/drive/api';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export default function ChatPage() {
  useChatRealtime();
  const { channelId } = useParams();
  const { data: channels, isLoading } = useMyChannels();
  const joiningDefaults = useEnsureDefaultChannels(channels);

  if (!channelId) {
    if (isLoading || joiningDefaults) return <div className="h-full" />;
    const fallback = channels?.find((c) => c.is_default && c.name === 'general') ?? channels?.[0];
    if (fallback) return <Navigate to={`/chat/${fallback.id}`} replace />;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <ChatDialogsHost />
        <p className="text-[14px] font-medium">You're not in any channels yet</p>
        <Button size="sm" onClick={() => openChatDialog('browse')}>
          Browse channels
        </Button>
      </div>
    );
  }

  return (
    <>
      <ChatDialogsHost />
      <ChannelView key={channelId} channelId={channelId} />
    </>
  );
}

/**
 * Everyone belongs in the company-wide default channels. New employees are
 * added by a database trigger; this covers accounts without an employee
 * record (e.g. admins) by self-joining the public defaults once.
 */
function useEnsureDefaultChannels(channels: ChannelSummary[] | undefined) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<'idle' | 'running' | 'done'>('idle');
  useEffect(() => {
    if (!channels || state !== 'idle') return;
    setState('running');
    void (async () => {
      try {
        const { data: auth } = await supabase.auth.getUser();
        const { data } = await db.from('channels').select('id').eq('is_default', true).eq('kind', 'public');
        const joined = new Set(channels.map((c) => c.id));
        const missing = ((data ?? []) as { id: string }[]).filter((c) => !joined.has(c.id));
        if (missing.length > 0 && auth.user) {
          await db.from('channel_members').insert(missing.map((c) => ({ channel_id: c.id, user_id: auth.user!.id })));
          await queryClient.invalidateQueries({ queryKey: chatKeys.channels() });
        }
      } finally {
        setState('done');
      }
    })();
  }, [channels, state, queryClient]);
  return state === 'running';
}

function ChannelView({ channelId }: { channelId: string }) {
  const { user } = useAuth();
  const socket = useChatSocket();
  const socketRef = useRef(socket);
  socketRef.current = socket;
  const sendWhenUploaded = useSendWhenUploaded();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const activities = useChatActivities();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const threadId = searchParams.get('thread') ?? undefined;
  const [selectedThreadParent, setSelectedThreadParent] = useState<ChatMessage | null>(null);
  // Changes each time the conversation is opened, also by clicking it again while it is open.
  // Opening and closing a thread, and going back, leave the messages where they are.
  const navigationType = useNavigationType();
  const opened = useRef({ seen: location.key, key: location.key });
  if (opened.current.seen !== location.key) {
    const moved = location.hash.startsWith('#m-')
      || (navigationType !== 'POP' && !threadId && !(location.state as { keepScroll?: boolean } | null)?.keepScroll);
    opened.current = { seen: location.key, key: moved ? location.key : opened.current.key };
  }
  const highlightId = location.hash.startsWith('#m-') ? location.hash.slice(3) : undefined;

  const { data: channels } = useMyChannels();
  const summary = channels?.find((c) => c.id === channelId);
  const channelQuery = useChannel(summary ? undefined : channelId); // only for channels you haven't joined
  const membersQuery = useChannelMembers(channelId);
  const { people, byId, isLoading: directoryLoading, isError: directoryError } = useDirectory();
  const send = useSendMessage();
  const markRead = useMarkRead();
  const join = useJoinChannel();
  const leave = useLeaveChannel();
  const updateMembership = useUpdateMembership();
  const { mutate: setChatHidden } = useSetChatHidden();
  const [addOpen, setAddOpen] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('messages');
  const memberIds = useMemo(() => (membersQuery.data ?? []).map((m) => m.user_id), [membersQuery.data]);

  const meta = summary ?? channelQuery.data;
  const isMember = Boolean(summary);
  const isDm = meta?.kind === 'dm';
  const dmOthers = (summary?.dm_user_ids ?? memberIds).filter((id) => id !== user?.id);
  // The conversation with yourself: nobody else in it.
  const selfDm = isDm && isMember && (summary?.dm_user_ids ?? []).length === 0;
  const dmMembersReady = !isDm || selfDm || (!directoryLoading && !directoryError && dmOthers.length > 0);
  const inactiveDm = isDm && dmMembersReady && isReadOnlyDm({ kind: 'dm', dm_user_ids: dmOthers }, byId, user?.id);
  const oneToOne = isDm && dmOthers.length === 1;
  const jamStatus = useJamStatus(channelId, isMember);
  const driveStatus = useDriveStatus();
  const composerRef = useRef<ComposerHandle>(null);
  useEffect(() => setReplyingTo(null), [channelId]);
  const invitedRoomSid = invitedRoom(searchParams);
  const jam = useJam();
  const inThisJam = jam?.target.channelId === channelId;
  const isPrivileged = user?.accessRole === 'admin' || user?.accessRole === 'manager';
  const canPost = isMember && dmMembersReady && !inactiveDm && (meta?.posting_policy !== 'managers' || isPrivileged);
  const dropZone = useFileDropZone({
    enabled: activeTab === 'messages' && canPost,
    onDropFiles: (dropped) => composerRef.current?.addFiles(dropped),
  });
  const isOwner = summary?.role === 'owner' || user?.accessRole === 'admin';
  const typing = useTypingRoom(socket, channelId, null, user?.id, isMember);

  useEffect(() => {
    if (!invitedRoomSid || !isMember || !meta || !dmMembersReady || inactiveDm) return;
    startJam({ channelId, title: channelLabel({ kind: meta.kind as 'public' | 'private' | 'dm', name: meta.name, dm_user_ids: summary?.dm_user_ids ?? memberIds }, byId, user?.id), expectedRoomSid: invitedRoomSid });
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('huddle');
      next.delete('jam');
      next.delete('room');
      return next;
    }, { replace: true });
  }, [invitedRoomSid, isMember, meta, dmMembersReady, inactiveDm, channelId, summary?.dm_user_ids, memberIds, byId, user?.id, setSearchParams]);
  const otherActivity = useMemo(() => {
    const best = new Map<string, (typeof activities)[number]>();
    for (const activity of activities) {
      if (activity.channelId === channelId) continue;
      const current = best.get(activity.channelId);
      if (!current || activityPriority(activity.kind) > activityPriority(current.kind)) best.set(activity.channelId, activity);
    }
    return [...best.values()].map((activity) => ({ activity, channel: channels?.find((candidate) => candidate.id === activity.channelId) }))
      .filter((item): item is { activity: (typeof activities)[number]; channel: ChannelSummary } =>
        Boolean(item.channel) && !item.channel!.hidden && (user?.accessRole === 'admin' || !isReadOnlyDm(item.channel!, byId, user?.id)));
  }, [activities, channels, channelId, byId, user?.id, user?.accessRole]);

  useEffect(() => onChannelRemoved((removed) => {
    if (removed !== channelId) return;
    toast('This channel was deleted by an admin');
    navigate('/chat', { replace: true });
  }), [channelId, navigate]);

  // Capture where the user left off once, so the "New" divider doesn't jump while reading.
  const [lastReadAt, setLastReadAt] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (lastReadAt !== undefined || !membersQuery.data) return;
    setLastReadAt(membersQuery.data.find((m) => m.user_id === user?.id)?.last_read_at ?? null);
  }, [membersQuery.data, lastReadAt, user?.id]);

  // Mark read on open and whenever new messages land while the tab is visible.
  const markTimer = useRef<ReturnType<typeof setTimeout>>();
  const { mutate: markChannelRead } = markRead;
  const scheduleMarkRead = useCallback(() => {
    if (!isMember) return;
    clearTimeout(markTimer.current);
    markTimer.current = setTimeout(() => {
      if (document.visibilityState === 'visible') markChannelRead(channelId);
    }, 800);
  }, [channelId, isMember, markChannelRead]);

  useEffect(() => {
    scheduleMarkRead();
    return () => clearTimeout(markTimer.current);
  }, [scheduleMarkRead, summary?.last_message_at]);

  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && scheduleMarkRead();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [scheduleMarkRead]);

  // Opening a chat you removed from your list puts it back. Only checked on open,
  // so removing the chat you are looking at does not immediately undo itself.
  const checkedHidden = useRef(false);
  useEffect(() => {
    if (checkedHidden.current || !summary) return;
    checkedHidden.current = true;
    if (summary.hidden) setChatHidden({ channelId, hidden: false });
  }, [summary, channelId, setChatHidden]);

  const openThread = useCallback(
    (message: ChatMessage) => {
      setSelectedThreadParent(message);
      setSearchParams((p) => (p.set('thread', message.id), p));
    },
    [setSearchParams],
  );
  const closeThread = useCallback(() => setSearchParams((p) => (p.delete('thread'), p), { state: { keepScroll: true } }), [setSearchParams]);
  const replyInChat = useCallback((message: ChatMessage) => {
    setActiveTab('messages');
    setReplyingTo(message);
    const target = new URL(window.location.href);
    target.searchParams.delete('thread');
    navigate(`${target.pathname}${target.search}`, { replace: true, state: { keepScroll: true } });
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [navigate]);
  const selectTab = useCallback((tab: string) => {
    setActiveTab(tab);
    if (tab !== 'messages') closeThread();
  }, [closeThread]);
  useEffect(() => {
    if (location.hash.startsWith('#m-') || threadId) setActiveTab('messages');
  }, [location.hash, threadId]);

  if (!meta) {
    if (channelQuery.isLoading || !channels) return <div className="h-full" />;
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-[14px] font-medium">This conversation isn't available</p>
        <p className="text-[13px] text-muted-foreground">It may be private, or it no longer exists.</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => navigate('/chat')}>
          Back to chat
        </Button>
      </div>
    );
  }

  const title = channelLabel({ kind: meta.kind as 'public' | 'private' | 'dm', name: meta.name, dm_user_ids: summary?.dm_user_ids ?? memberIds }, byId, user?.id);
  const prefix = isDm ? '' : '#';
  const intro = selfDm
    ? 'This is your space. Draft messages, list your to-dos, or keep links and files handy. Nobody else can see it.'
    : isDm
    ? `This is the beginning of your conversation with ${title}.`
    : meta.topic
      ? `This is the start of #${meta.name}. ${meta.topic}`
      : `This is the start of #${meta.name}.`;

  return (
    <div className="flex h-full min-h-0">
      {pinsOpen ? <PinnedMessagesDialog channelId={channelId} onClose={() => setPinsOpen(false)} /> : null}
      <section className="relative flex min-w-0 flex-1 flex-col" aria-label={title} {...dropZone.dropProps}>
        <FileDropOverlay visible={dropZone.dragging} target={`${prefix}${title}`} maxFileBytes={driveStatus.data?.maxFileBytes} />
        {/* channel header */}
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
          {isDm ? (
            selfDm || dmOthers.length === 1 ? (
              <PersonAvatar tinted person={byId.get(selfDm ? user?.id ?? '' : dmOthers[0])} className="h-6 w-6 rounded" presence={!selfDm} />
            ) : (
              <Users className="h-4 w-4 text-muted-foreground" aria-hidden />
            )
          ) : meta.kind === 'private' ? (
            <Lock className="h-4 w-4 text-muted-foreground" aria-hidden />
          ) : meta.posting_policy === 'managers' ? (
            <Megaphone className="h-4 w-4 text-muted-foreground" aria-hidden />
          ) : (
            <Hash className="h-4 w-4 text-muted-foreground" aria-hidden />
          )}
          {isDm && dmOthers.length === 1 && !inactiveDm ? <InJamMark userId={dmOthers[0]} /> : null}
          <h2 className="truncate text-[14px] font-semibold">{title}</h2>
          {isDm && dmOthers.length === 1 && !inactiveDm ? <DmStatus userId={dmOthers[0]} /> : null}
          {inactiveDm && user?.accessRole === 'admin' ? (
            <span role="img" aria-label="Deactivated account" title="Deactivated account" className="shrink-0 text-amber-500">
              <UserX className="h-4 w-4" aria-hidden />
            </span>
          ) : null}
          {meta.topic ? <p className="hidden min-w-0 truncate text-[13px] text-muted-foreground sm:block">{meta.topic}</p> : null}

          <div className="ml-auto flex items-center gap-0.5">
            {isMember ? <HeaderButton label="Pinned messages" className="hidden sm:flex" onClick={() => setPinsOpen(true)}><Pin className="h-4 w-4" /></HeaderButton> : null}
            {isMember && dmMembersReady && !inactiveDm && !selfDm ? (
              <button type="button" onClick={() => startJam({ channelId, title, expectedRoomSid: jamStatus.data?.roomSid ?? undefined, announceOnConnect: !jamStatus.data?.active })} className={cn('mr-1 inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium transition-colors', inThisJam || jamStatus.data?.active ? 'bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300' : 'text-muted-foreground hover:bg-muted hover:text-foreground')} aria-label={inThisJam ? 'Open the Jam you are in' : jamStatus.data?.active ? `Join Jam, ${jamStatus.data.participants} people inside` : 'Start Jam'}>
                <Headphones className="h-4 w-4" />
                <span className="hidden sm:inline">{inThisJam ? 'In Jam' : jamStatus.data?.active ? 'Join Jam' : 'Jam'}</span>
                {jamStatus.data?.active ? <span className="rounded-md bg-emerald-500/15 px-1.5 tabular-nums">{jamStatus.data.participants}</span> : null}
              </button>
            ) : null}
            {!isDm ? (
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="flex h-8 items-center gap-1.5 rounded-md px-2 text-[12px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    aria-label={`${memberIds.length} members`}
                  >
                    <span className="hidden gap-0.5 sm:flex" aria-hidden>
                      {memberIds.slice(0, 3).map((id) => <PersonAvatar key={id} tinted person={byId.get(id)} className="h-5 w-5 rounded" />)}
                    </span>
                    <Users className="h-4 w-4 sm:hidden" />
                    <span className="tabular-nums">{memberIds.length}</span>
                  </button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-72 p-0">
                  <div className="flex items-center justify-between border-b border-border px-3 py-2">
                    <span className="text-[13px] font-semibold">Members</span>
                    {isOwner && isMember && !meta.is_default ? (
                      <Button size="sm" variant="ghost" className="h-7 gap-1.5 px-2 text-[12px]" onClick={() => setAddOpen(true)}>
                        <UserPlus className="h-3.5 w-3.5" /> Add people
                      </Button>
                    ) : null}
                  </div>
                  <ul className="max-h-72 overflow-y-auto p-1">
                    {(membersQuery.data ?? []).map((m) => {
                      const person = byId.get(m.user_id);
                      return (
                        <li key={m.user_id} className="flex items-center gap-2 rounded px-2 py-1.5">
                          <PersonAvatar tinted person={person} className="h-6 w-6 rounded" presence />
                          <InJamMark userId={m.user_id} />
                          <span className="min-w-0 truncate text-[13px]">{person?.full_name ?? 'Former member'}</span>
                          <StatusEmoji userId={m.user_id} />
                          <span className="flex-1" />
                          {m.role === 'owner' ? <span className="text-[11px] text-muted-foreground">Owner</span> : null}
                        </li>
                      );
                    })}
                  </ul>
                </PopoverContent>
              </Popover>
            ) : null}
            {isMember ? (
              <HeaderButton
                label={summary?.starred ? 'Unstar' : 'Star'}
                className="hidden sm:flex"
                onClick={() => updateMembership.mutate({ channelId, patch: { starred: !summary?.starred } })}
              >
                <Star className={cn('h-4 w-4', summary?.starred && 'fill-amber-400 text-amber-400')} />
              </HeaderButton>
            ) : null}
            <HeaderButton label="Search messages" className="hidden sm:flex" onClick={() => openChatDialog('search')}>
              <Search className="h-4 w-4" />
            </HeaderButton>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Channel options"
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                {/* The header has no room for these on a phone. */}
                <DropdownMenuItem className="sm:hidden" onSelect={() => openChatDialog('search')}>
                  <Search className="mr-2 h-4 w-4" /> Search messages
                </DropdownMenuItem>
                {isMember ? (
                  <>
                    <DropdownMenuItem className="sm:hidden" onSelect={() => setPinsOpen(true)}>
                      <Pin className="mr-2 h-4 w-4" /> Pinned messages
                    </DropdownMenuItem>
                    <DropdownMenuItem className="sm:hidden" onSelect={() => updateMembership.mutate({ channelId, patch: { starred: !summary?.starred } })}>
                      <Star className={cn('mr-2 h-4 w-4', summary?.starred && 'fill-amber-400 text-amber-400')} /> {summary?.starred ? 'Unstar' : 'Star'}
                    </DropdownMenuItem>
                  </>
                ) : null}
                {isMember ? (
                  <DropdownMenuItem onSelect={() => updateMembership.mutate({ channelId, patch: { muted: !summary?.muted } })}>
                    {summary?.muted ? <Bell className="mr-2 h-4 w-4" /> : <BellOff className="mr-2 h-4 w-4" />}
                    {summary?.muted ? 'Unmute' : 'Mute'}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                  onSelect={() => {
                    void navigator.clipboard.writeText(`${window.location.origin}/chat/${channelId}`);
                    toast.success('Link copied');
                  }}
                >
                  <Link2 className="mr-2 h-4 w-4" /> Copy link
                </DropdownMenuItem>
                {!isDm && user?.accessRole === 'admin' ? (
                  <DropdownMenuItem onSelect={() => setRenameOpen(true)}>
                    <Pencil className="mr-2 h-4 w-4" /> Rename channel
                  </DropdownMenuItem>
                ) : null}
                {!isDm && user?.accessRole === 'admin' && !meta.is_default ? (
                  <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleteOpen(true)}>
                    <Trash2 className="mr-2 h-4 w-4" /> Delete channel
                  </DropdownMenuItem>
                ) : null}
                {isMember && !isDm && !meta.is_default ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-destructive focus:text-destructive"
                      onSelect={async () => {
                        if (meta.kind === 'private') {
                          const ok = await confirmDialog({
                            title: `Leave #${meta.name}?`,
                            description: 'You will need an invite to rejoin a private channel.',
                            confirmLabel: 'Leave channel',
                            destructive: true,
                          });
                          if (!ok) return;
                        }
                        await leave.mutateAsync(channelId);
                        navigate('/chat');
                      }}
                    >
                      <LogOut className="mr-2 h-4 w-4" /> Leave channel
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <ChannelResourceBar channelId={channelId} active={activeTab} onActiveChange={selectTab} canEdit={isMember && dmMembersReady && !inactiveDm} />

        {otherActivity.length > 0 ? (
          <div className="flex gap-1.5 overflow-x-auto border-b border-border px-4 py-1.5" aria-label="Activity in other chats">
            {otherActivity.map(({ activity, channel }) => (
              <Link key={channel.id} to={`/chat/${channel.id}`} className="inline-flex max-w-[280px] shrink-0 items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-[12px] text-muted-foreground transition-colors hover:text-foreground">
                <span className="max-w-28 truncate font-medium text-foreground">{channelLabel(channel, byId, user?.id)}</span>
                <ActivityIcon kind={activity.kind} label={`${activity.parentId ? 'In a thread: ' : ''}${activityLabel(activity, byId)}`} />
              </Link>
            ))}
          </div>
        ) : null}

        {activeTab === 'messages' ? <><MessageList
          channelId={channelId}
          channelTitle={`${prefix}${title}`}
          intro={intro}
          byId={byId}
          people={people}
          canReact={isMember && dmMembersReady && !inactiveDm}
          readOnly={isDm && (!dmMembersReady || inactiveDm)}
          lastReadAt={lastReadAt ?? null}
          onOpenThread={openThread}
          onReply={canPost ? replyInChat : undefined}
          highlightId={highlightId}
          openKey={opened.current.key}
          oneToOne={oneToOne}
          isMember={isMember}
          isChannel={!isDm}
        />

        <div className="shrink-0 px-4 pb-4 pt-1">
          {canPost && isDm && dmOthers.length === 1 ? <PausedNotice userId={dmOthers[0]} name={title} /> : null}
          {isMember && dmMembersReady && !inactiveDm ? <TypingIndicator activities={typing.activities} byId={byId} /> : null}
          {canPost ? (
            <Composer
              ref={composerRef}
              key={channelId}
              channelId={channelId}
              people={people}
              draftUserId={user?.id}
              maxFileBytes={driveStatus.data?.maxFileBytes}
              placeholder={`Message ${prefix}${title}`}
              onTypingChange={typing.notifyTyping}
              onRecordingChange={typing.notifyRecording}
              placeholderHint={selfDm ? 'Jot something down' : undefined}
              onCreatePoll={() => setPollOpen(true)}
              replyingTo={replyingTo}
              onCancelReply={() => setReplyingTo(null)}
              onSubmit={async ({ body, mentions, files, uploads, onUploadProgress }) => {
                const metadata = replyingTo ? { reply_to_id: replyingTo.id } : undefined;
                if (uploads.length > 0 && user) {
                  sendWhenUploaded(() => socketRef.current, { channelId, parentId: null, userId: user.id, body, mentions, uploads, metadata });
                  setReplyingTo(null);
                  return;
                }
                const message = await send.mutateAsync({ channelId, body, mentions, files, onUploadProgress, metadata });
                setReplyingTo(null);
                if (socket?.connected) socket.emit('chat:message:sent', { channelId, parentId: null, messageId: message.id });
              }}
            />
          ) : inactiveDm ? (
            <p className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-4 py-3 text-[13px] text-muted-foreground">
              This account is deactivated. You can read the conversation history, but new messages are disabled.
            </p>
          ) : isDm && !dmMembersReady ? (
            <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-[13px] text-muted-foreground">
              {directoryError ? 'Could not verify this conversation. Please refresh to try again.' : 'Checking conversation members…'}
            </p>
          ) : !isMember ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3">
              <p className="text-[13px] text-muted-foreground">
                You're viewing <span className="font-medium text-foreground">#{meta.name}</span>
              </p>
              <Button
                size="sm"
                disabled={join.isPending}
                onClick={() => join.mutate(channelId, { onError: (e) => toast.error(e instanceof Error ? e.message : 'Could not join') })}
              >
                Join channel
              </Button>
            </div>
          ) : (
            <p className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-[13px] text-muted-foreground">
              Only admins and managers can post in #{meta.name}. You can still react and read along.
            </p>
          )}
        </div>
        </> : <ChannelResourceView channelId={channelId} active={activeTab} canEdit={isMember && dmMembersReady && !inactiveDm} byId={byId} members={memberIds} />}
      </section>

      {activeTab === 'messages' && threadId ? (
        <ThreadPane
          socket={socket}
          parentId={threadId}
          initialParent={selectedThreadParent?.id === threadId ? selectedThreadParent : undefined}
          channelTitle={`${prefix}${title}`}
          byId={byId}
          people={people}
          canPost={canPost}
          canReact={isMember && dmMembersReady && !inactiveDm}
          readOnly={isDm && (!dmMembersReady || inactiveDm)}
          maxFileBytes={driveStatus.data?.maxFileBytes}
          oneToOne={oneToOne}
          isMember={isMember}
          onClose={closeThread}
          onReply={canPost ? replyInChat : undefined}
          highlightId={highlightId}
        />
      ) : null}

      {!isDm && user?.accessRole === 'admin' && meta.name ? (
        <DeleteChannelDialog
          channelId={channelId}
          name={meta.name}
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          onDeleted={() => {
            socket?.emit('chat:channel:removed', { channelId });
            navigate('/chat');
          }}
        />
      ) : null}
      {isOwner && !isDm ? (
        <AddMembersDialog channelId={channelId} existing={memberIds} open={addOpen} onOpenChange={setAddOpen} />
      ) : null}
      {pollOpen ? <CreatePollDialog channelId={channelId} onClose={() => setPollOpen(false)} /> : null}
      {!isDm && user?.accessRole === 'admin' && meta.name ? (
        <RenameChannelDialog
          channelId={channelId}
          currentName={meta.name}
          isPrivate={meta.kind === 'private'}
          open={renameOpen}
          onOpenChange={setRenameOpen}
        />
      ) : null}
    </div>
  );
}

/** Online or not, and the status, next to the name in a direct conversation. */
function DmStatus({ userId }: { userId: string }) {
  const presence = usePresence(userId);
  const status = useStatus(userId);
  return (
    <span className="hidden min-w-0 items-center gap-1.5 truncate text-[12px] text-muted-foreground sm:flex">
      <PresenceDot userId={userId} />
      <span className="shrink-0">{PRESENCE_LABEL[presence]}</span>
      {statusTitle(status) ? <span className="truncate" title={[statusTitle(status), untilLabel(status.clearsAt)].filter(Boolean).join(' ')}>· {statusTitle(status)}</span> : null}
    </span>
  );
}

function PausedNotice({ userId, name }: { userId: string; name: string }) {
  const { pausedUntil, focus } = useStatus(userId);
  if (!pausedUntil) return null;
  return (
    <p className="flex items-center gap-1.5 px-1 pb-1 text-[12px] text-muted-foreground">
      {focus ? <Target className="h-3.5 w-3.5" aria-hidden /> : <BellOff className="h-3.5 w-3.5" aria-hidden />}
      {name} {focus ? 'is in focus mode' : 'has paused notifications'} {untilLabel(pausedUntil)}.
    </p>
  );
}

function HeaderButton({ label, onClick, className, children }: { label: string; onClick: () => void; className?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn('flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', className)}
    >
      {children}
    </button>
  );
}
