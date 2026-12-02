import { forwardRef, memo, useState, type ComponentProps } from 'react';
import { BellOff, Bookmark, Check, Clock3, Copy, CornerUpLeft, FileText, Forward, Link2, Pin, Plus, MessageSquareText, MoreHorizontal, Pencil, SmilePlus, Tag, Trash2, UserRoundPlus, MailOpen } from 'lucide-react';
import { toast } from 'sonner';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateTask } from '@/features/projects/api';
import { chatKeys, useDeleteMessage, useEditMessage, useFileLink, useSetMessageLabels, useToggleReaction } from '../api';
import { dayLabel, formatBytes, RichText, timeLabel, tokensToNames } from '../format';
import { MESSAGE_LABELS, labelDefinition, labelsOf } from '../labels';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { ProfileTrigger } from './ProfilePanel';
import { EmojiPicker } from './EmojiPicker';
import { useQuickEmoji } from '../emoji';
import type { Attachment, ChatMessage, DirectoryPerson } from '../types';
import { Composer } from './Composer';
import { PersonAvatar } from './PersonAvatar';
import { InJamMark, StatusEmoji } from '../presence';
import { extractPreviewUrls } from '../link-preview';
import { LinkPreviewCard } from './LinkPreviewCard';
import { DeliveryTicks, ViewCount } from './MessageReceipts';
import { ChatFilePreview } from './ChatFilePreview';
import { PollCard } from './PollCard';
import { ForwardMessageDialog, PinnedMessagesDialog } from './MessageToolsDialogs';
import type { DeliveryState } from '../receipts';
import { markMessageUnread, useMessageActions, useSetMessageReminder, useToggleMessageAction } from '../message-tools';

interface MessageItemProps {
  message: ChatMessage;
  compact: boolean;
  byId: Map<string, DirectoryPerson>;
  people: DirectoryPerson[];
  canReact: boolean;
  readOnly?: boolean;
  onOpenThread?: (message: ChatMessage) => void;
  onReply?: (message: ChatMessage) => void;
  highlighted?: boolean;
  /** Ticks on your own message in a one-to-one chat. */
  delivery?: DeliveryState;
  /** How many people have seen it, in group chats and channels. */
  views?: number;
  /** Channels can carry labels; direct conversations cannot. */
  isChannel?: boolean;
}

export const MessageItem = memo(function MessageItem(props: MessageItemProps) {
  const { message, byId } = props;
  if (message.author_kind === 'system' && message.metadata?.event === 'user_joined_flow') {
    const savedName = message.metadata.subject_name;
    const name = (message.user_id ? byId.get(message.user_id)?.full_name : undefined) ?? (typeof savedName === 'string' ? savedName : 'A teammate');
    return <div id={`m-${message.id}`} role="note" className="flex items-start gap-3 px-4 py-2">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><UserRoundPlus className="h-4 w-4" aria-hidden /></span>
      <div className="min-w-0 flex-1"><p className="text-[13px] leading-5 text-foreground"><span className="font-medium">{name}</span> joined Flow</p><p className="text-[12px] text-muted-foreground">You can message each other here.</p></div>
      <time className="shrink-0 self-start text-[11px] text-muted-foreground" dateTime={message.created_at}>{timeLabel(message.created_at)}</time>
    </div>;
  }
  return <RegularMessageItem {...props} />;
});

function RegularMessageItem({
  message,
  compact,
  byId,
  people,
  canReact,
  readOnly = false,
  onOpenThread,
  onReply,
  highlighted,
  delivery,
  views,
  isChannel = false,
}: MessageItemProps) {
  const { user, session } = useAuth();
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reactOpen, setReactOpen] = useState(false);
  const { quick: quickEmoji, save: saveQuickEmoji } = useQuickEmoji(user?.id);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [forwardOpen, setForwardOpen] = useState(false);
  const [pinsOpen, setPinsOpen] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: actions } = useMessageActions(message.channel_id);
  const toggleAction = useToggleMessageAction();
  const setReminder = useSetMessageReminder();
  const editMessage = useEditMessage();
  const deleteMessage = useDeleteMessage();
  const toggleReaction = useToggleReaction();
  const setLabels = useSetMessageLabels();

  const author = message.user_id ? byId.get(message.user_id) : undefined;
  const isAssistant = message.author_kind === 'assistant';
  const authorName = isAssistant ? 'Assistant' : message.author_kind === 'system' ? 'Workflow' : author?.full_name ?? 'Former member';
  const mine = message.user_id === user?.id;
  const isAdmin = user?.accessRole === 'admin';
  const deleted = Boolean(message.deleted_at);
  const rootId = message.parent_id ?? message.id;
  const isSaved = actions?.saved.has(message.id) ?? false;
  const isPinned = actions?.pinned.has(message.id) ?? false;
  const isMuted = actions?.muted.has(rootId) ?? false;
  const reminder = actions?.reminders.get(message.id);
  const messageLabels = labelsOf(message.metadata);

  const toggleLabel = (label: string) => {
    const next = messageLabels.includes(label) ? messageLabels.filter((item) => item !== label) : [...messageLabels, label];
    setLabels.mutate(
      { message, labels: next },
      { onError: (error) => toast.error(error instanceof Error ? error.message : 'Could not update labels') },
    );
  };
  const forwarded = message.metadata?.forwarded_from as { author?: string } | undefined;
  const reply = message.metadata?.reply_to as { id?: string; parent_id?: string | null; author?: string; body?: string } | undefined;

  const reactionGroups = groupReactions(message.reactions, user?.id);

  const react = (emoji: string) => {
    if (!canReact || message.pending) return;
    const active = message.reactions.some((r) => r.emoji === emoji && r.user_id === user?.id);
    toggleReaction.mutate({ message, emoji, active });
  };

  const copyLink = async () => {
    const url = `${window.location.origin}/chat/${message.channel_id}${message.parent_id ? `?thread=${message.parent_id}` : ''}#m-${message.id}`;
    await navigator.clipboard.writeText(url);
    toast.success('Link copied');
  };

  const act = async (kind: 'saved' | 'pinned' | 'muted', active: boolean) => {
    try {
      await toggleAction.mutateAsync({ message, kind, active });
      toast.success(kind === 'saved' ? active ? 'Removed from saved' : 'Saved for later' : kind === 'pinned' ? active ? 'Message unpinned' : 'Message pinned' : active ? 'Reply notifications on' : 'Reply notifications off');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not update message'); }
  };
  const remind = async (minutes?: number) => {
    try {
      await setReminder.mutateAsync({ message, currentId: reminder?.id, remindAt: minutes ? new Date(Date.now() + minutes * 60_000).toISOString() : undefined });
      toast.success(minutes ? 'Reminder set' : 'Reminder removed');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not set reminder'); }
  };

  return (
    <div
      id={`m-${message.id}`}
      // Focusable by tap or click, so touch screens can open the actions without showing them on every row.
      tabIndex={-1}
      className={cn(
        'group relative flex gap-3 px-4 outline-none transition-colors hover:bg-muted/40',
        compact ? 'py-0.5' : 'pb-0.5 pt-2',
        (menuOpen || reactOpen || editing) && 'bg-muted/40',
        highlighted && 'bg-primary/5',
        message.pending && 'opacity-60',
      )}
    >
      <div className="w-8 shrink-0">
        {compact ? (
          <span className="invisible block pt-1 text-right text-[10px] leading-5 text-muted-foreground group-hover:visible">
            {timeLabel(message.created_at).replace(/ [AP]M$/, '')}
          </span>
        ) : (
          <ProfileTrigger person={message.author_kind === 'user' ? author : undefined}>
            <PersonAvatar tinted person={author} assistant={isAssistant} presence={message.author_kind === 'user'} />
          </ProfileTrigger>
        )}
      </div>

      <div className="min-w-0 flex-1">
        {!compact ? (
          <div className="flex items-baseline gap-2">
            {message.author_kind === 'user' ? <InJamMark userId={message.user_id} className="-mr-0.5 self-center" /> : null}
            <ProfileTrigger person={message.author_kind === 'user' ? author : undefined}>
              <span className="truncate text-[14px] font-semibold leading-5 hover:underline">{authorName}</span>
            </ProfileTrigger>
            {message.author_kind === 'user' ? <StatusEmoji userId={message.user_id} className="self-center" /> : null}
            {isAssistant ? (
              <span className="text-[12px] text-muted-foreground">AI</span>
            ) : null}
            <time className="text-[11px] text-muted-foreground" dateTime={message.created_at}>
              {timeLabel(message.created_at)}
            </time>
          </div>
        ) : null}

        {forwarded?.author && !deleted ? <div className="mb-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground"><Forward className="h-3 w-3" />Forwarded from <span className="font-medium text-foreground">{forwarded.author}</span></div> : null}
        {reply?.id && !deleted ? <Link to={`/chat/${message.channel_id}${reply.parent_id ? `?thread=${reply.parent_id}` : ''}#m-${reply.id}`} className="mb-1.5 block max-w-xl rounded-md border-l-[3px] border-primary bg-primary/5 px-2.5 py-1.5 text-left hover:bg-primary/10"><span className="block truncate text-xs font-semibold text-primary">{reply.author ?? 'Former member'}</span><span className="block truncate text-xs text-muted-foreground">{reply.body || 'Attachment'}</span></Link> : null}
        {isPinned && !deleted ? <button type="button" onClick={() => setPinsOpen(true)} className="mb-1 flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"><Pin className="h-3 w-3" />Pinned</button> : null}

        {editing ? (
          <div className="py-1">
            <Composer
              compact
              people={people}
              allowFiles={false}
              placeholder="Edit message"
              submitLabel="Save"
              initialText={tokensToNames(message.body, byId)}
              initialPicked={message.mentions.map((id) => byId.get(id)).filter((p): p is DirectoryPerson => Boolean(p))}
              onCancel={() => setEditing(false)}
              onSubmit={async ({ body, mentions }) => {
                setEditing(false);
                if (body !== message.body) await editMessage.mutateAsync({ message, body, mentions });
              }}
            />
          </div>
        ) : deleted ? (
          <p className="text-[14px] italic leading-relaxed text-muted-foreground">This message was deleted.</p>
        ) : typeof message.metadata?.poll_id === 'string' ? null : (
          <div className="break-words text-[14px] leading-relaxed text-foreground/90">
            <RichText body={message.body} byId={byId} meId={user?.id} />
            {message.edited_at ? <span className="ml-1 text-[11px] text-muted-foreground">(edited)</span> : null}
          </div>
        )}

        {!deleted && isChannel && messageLabels.length > 0 ? (
          <div className="mt-1 flex flex-wrap items-center gap-1">
            {messageLabels.map((id) => {
              const label = labelDefinition(id);
              if (!label) return null;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => toggleLabel(id)}
                  title={`Remove the ${label.label} label`}
                  className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${label.className}`}
                >
                  {label.label}
                  <span aria-hidden className="opacity-60">×</span>
                </button>
              );
            })}
          </div>
        ) : null}

        {!deleted ? extractPreviewUrls(message.body).map((url) => <LinkPreviewCard key={url} url={url} token={session?.access_token} />) : null}
        {!deleted && typeof message.metadata?.poll_id === 'string' ? <PollCard pollId={message.metadata.poll_id} channelId={message.channel_id} readOnly={readOnly || !canReact} /> : null}

        {isAssistant && !deleted ? <ProposedTasks message={message} canCreate={message.metadata?.requested_by === user?.id} /> : null}

        {!deleted && message.message_attachments.length > 0 ? (
          <div className="mt-1.5 flex flex-wrap gap-2">
            {message.message_attachments.map((file, index) => (
              <AttachmentView key={file.id} file={file} onPreview={() => setPreviewIndex(index)} />
            ))}
          </div>
        ) : null}
        {previewIndex !== null ? (
          <ChatFilePreview
            files={message.message_attachments}
            startIndex={previewIndex}
            author={<PersonAvatar person={author} assistant={isAssistant} className="h-9 w-9" />}
            caption={`${authorName}, ${dayLabel(message.created_at)} ${timeLabel(message.created_at)}`}
            onClose={() => setPreviewIndex(null)}
          />
        ) : null}

        {reactionGroups.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {reactionGroups.map((group) => (
              <Tooltip key={group.emoji}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => react(group.emoji)}
                    disabled={!canReact}
                    aria-pressed={group.mine}
                    className={cn(
                      'flex h-6 items-center gap-1 rounded-md border px-2 text-[12px] transition-colors',
                      group.mine ? 'border-primary/40 bg-primary/10 text-primary' : 'border-border bg-background hover:border-foreground/20',
                    )}
                  >
                    <span>{group.emoji}</span>
                    <span className="font-medium tabular-nums">{group.userIds.length}</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-[240px] text-[12px]">
                  {group.userIds.map((id) => (id === user?.id ? 'You' : byId.get(id)?.full_name ?? 'Someone')).join(', ')}
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
        ) : null}

        {onOpenThread && message.reply_count > 0 ? (
          <button
            type="button"
            onClick={() => onOpenThread(message)}
            className="-ml-2 mt-1 flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-primary outline-none transition-colors hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <MessageSquareText className="h-3.5 w-3.5" aria-hidden />
            {message.reply_count} {message.reply_count === 1 ? 'reply' : 'replies'}
            {message.last_reply_at ? (
              <span className="font-normal text-muted-foreground">Last reply {timeLabel(message.last_reply_at)}</span>
            ) : null}
          </button>
        ) : null}
      </div>

      {!editing && (delivery || (views !== undefined && (views > 0 || mine))) ? (
        // Off, so receipts changing inside the message log are not read out one by one.
        <div className="-mr-2 flex shrink-0 items-end justify-end" aria-live="off">
          {delivery ? <DeliveryTicks messageId={message.id} state={delivery} /> : <ViewCount messageId={message.id} views={views ?? 0} byId={byId} meId={user?.id} />}
        </div>
      ) : null}

      {!editing && !deleted && !message.pending ? (
        <div
          className={cn(
            'absolute -top-3 right-14 z-10 flex items-center rounded-lg border border-border bg-popover p-0.5 shadow-soft',
            // While one of its popups is open it must stay, wherever the pointer is: the popup is
            // placed next to its button, and without a place it would jump to the corner of the page.
            !menuOpen && !reactOpen && 'hidden group-hover:flex group-focus-within:flex sm:hidden sm:group-hover:flex sm:group-focus-within:flex',
          )}
        >
          {canReact ? quickEmoji.slice(0, 3).map((emoji) => (
            <ActionButton key={emoji} label={`React ${emoji}`} onClick={() => react(emoji)}>
              <span className="text-[15px] leading-none" aria-hidden>{emoji}</span>
            </ActionButton>
          )) : null}
          {canReact ? (
            <Popover open={reactOpen} onOpenChange={setReactOpen}>
              <PopoverTrigger asChild>
                <ActionButton label="Add reaction">
                  <SmilePlus className="h-4 w-4" />
                </ActionButton>
              </PopoverTrigger>
              <PopoverContent side="top" align="end" collisionPadding={8} className="w-auto p-0">
                <EmojiPicker
                  quick={quickEmoji}
                  onQuickChange={saveQuickEmoji}
                  onPick={(emoji) => {
                    react(emoji);
                    setReactOpen(false);
                  }}
                />
              </PopoverContent>
            </Popover>
          ) : null}
          {onReply && !readOnly ? <ActionButton label="Reply" onClick={() => onReply(message)}><CornerUpLeft className="h-4 w-4" /></ActionButton> : null}
          {onOpenThread && !message.parent_id ? (
            <ActionButton label="Reply in thread" onClick={() => onOpenThread(message)}>
              <MessageSquareText className="h-4 w-4" />
            </ActionButton>
          ) : null}
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <ActionButton label="More actions">
                <MoreHorizontal className="h-4 w-4" />
              </ActionButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              {onReply && !readOnly ? <DropdownMenuItem onSelect={() => onReply(message)}><CornerUpLeft className="mr-2 h-4 w-4" />Reply in chat</DropdownMenuItem> : null}
              {onOpenThread && !message.parent_id ? <DropdownMenuItem onSelect={() => onOpenThread(message)}><MessageSquareText className="mr-2 h-4 w-4" />Reply in thread</DropdownMenuItem> : null}
              {!message.parent_id ? <DropdownMenuItem onSelect={() => void markMessageUnread(message).then(() => { navigate('/home'); void queryClient.invalidateQueries({ queryKey: chatKeys.channels() }); }).catch((error) => toast.error(error instanceof Error ? error.message : 'Could not mark unread'))}><MailOpen className="mr-2 h-4 w-4" />Mark unread</DropdownMenuItem> : null}
              <DropdownMenuItem onSelect={() => void act('saved', isSaved)}><Bookmark className="mr-2 h-4 w-4" />{isSaved ? 'Remove from saved' : 'Add to saved'}</DropdownMenuItem>
              {canReact ? (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger><SmilePlus className="mr-2 h-4 w-4" />React with</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-52">
                    <div className="grid grid-cols-6 gap-0.5 p-1">
                      {quickEmoji.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => react(emoji)}
                          className="flex h-7 w-7 items-center justify-center rounded text-base hover:bg-muted"
                          aria-label={`React with ${emoji}`}
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => setReactOpen(true)}>
                      <SmilePlus className="mr-2 h-4 w-4" /> More emoji…
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              ) : null}
              {isChannel && !readOnly ? (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger><Tag className="mr-2 h-4 w-4" />Labels</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-56">
                    {MESSAGE_LABELS.map((label) => {
                      const active = messageLabels.includes(label.id);
                      return (
                        <DropdownMenuItem key={label.id} onSelect={() => toggleLabel(label.id)}>
                          <span className={`mr-2 inline-flex h-2 w-2 rounded-full ${active ? 'bg-primary' : 'bg-border'}`} aria-hidden />
                          {label.label}
                          {active ? <Check className="ml-auto h-3.5 w-3.5" aria-hidden /> : null}
                        </DropdownMenuItem>
                      );
                    })}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              ) : null}
              <DropdownMenuSub><DropdownMenuSubTrigger><Clock3 className="mr-2 h-4 w-4" />{reminder ? 'Change reminder' : 'Add a reminder'}</DropdownMenuSubTrigger><DropdownMenuSubContent className="w-48">{[[20, 'In 20 minutes'], [60, 'In 1 hour'], [1440, 'Tomorrow'], [10080, 'Next week']].map(([minutes, label]) => <DropdownMenuItem key={minutes} onSelect={() => void remind(Number(minutes))}>{label}</DropdownMenuItem>)}{reminder ? <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => void remind()}>Remove reminder</DropdownMenuItem></> : null}</DropdownMenuSubContent></DropdownMenuSub>
              <DropdownMenuItem onSelect={() => void act('muted', isMuted)}><BellOff className="mr-2 h-4 w-4" />{isMuted ? 'Turn on notifications for replies' : 'Turn off notifications for replies'}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void copyLink()}>
                <Link2 className="mr-2 h-4 w-4" /> Copy link
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(tokensToNames(message.body, byId)).then(() => toast.success('Message copied')).catch(() => toast.error('Could not copy message'))}><Copy className="mr-2 h-4 w-4" />Copy message</DropdownMenuItem>
              {!readOnly ? <DropdownMenuItem onSelect={() => setForwardOpen(true)}><Forward className="mr-2 h-4 w-4" />Forward message</DropdownMenuItem> : null}
              {!readOnly ? <DropdownMenuItem onSelect={() => void act('pinned', isPinned)}><Pin className="mr-2 h-4 w-4" />{isPinned ? 'Unpin from conversation' : 'Pin to this conversation'}</DropdownMenuItem> : null}
              {mine && !readOnly ? (
                <DropdownMenuItem onSelect={() => setEditing(true)}>
                  <Pencil className="mr-2 h-4 w-4" /> Edit message
                </DropdownMenuItem>
              ) : null}
              {(mine || isAdmin) && !readOnly ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    onSelect={() => {
                      void confirmDialog({
                        title: 'Delete this message?',
                        description: 'This cannot be undone. Everyone in the conversation loses it.',
                        confirmLabel: 'Delete message',
                        destructive: true,
                      }).then((ok) => { if (ok) deleteMessage.mutate(message); });
                    }}
                  >
                    <Trash2 className="mr-2 h-4 w-4" /> Delete message
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : null}
      {forwardOpen ? <ForwardMessageDialog message={message} onClose={() => setForwardOpen(false)} /> : null}
      {pinsOpen ? <PinnedMessagesDialog channelId={message.channel_id} onClose={() => setPinsOpen(false)} /> : null}
    </div>
  );
}


const ActionButton = forwardRef<HTMLButtonElement, { label: string } & ComponentProps<'button'>>(
  ({ label, children, ...props }, ref) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          ref={ref}
          type="button"
          aria-label={label}
          className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          {...props}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-[12px]">
        {label}
      </TooltipContent>
    </Tooltip>
  ),
);
ActionButton.displayName = 'ActionButton';

function AttachmentView({ file, onPreview }: { file: Attachment; onPreview: () => void }) {
  const { data: link, isSuccess, isError } = useFileLink(file.storage_path);
  const [broken, setBroken] = useState(false);
  const url = link?.url;
  const unavailable = isError || (isSuccess && !link);
  const isImage = file.mime_type?.startsWith('image/') && file.mime_type !== 'image/svg+xml';
  if (isImage && !broken && !unavailable) {
    return (
      <button type="button" onClick={onPreview} className="block cursor-zoom-in overflow-hidden rounded-md border border-border bg-muted text-left" aria-label={`Preview ${file.file_name}`}>
        {url ? (
          <img src={url} alt={file.file_name} loading="lazy" onError={() => setBroken(true)} className="max-h-64 max-w-[360px] object-contain" />
        ) : (
          <div className="h-32 w-48 animate-pulse" />
        )}
      </button>
    );
  }
  if (file.mime_type?.startsWith('audio/') && !broken && !unavailable) {
    return (
      <div className="max-w-full rounded-md border border-border bg-card p-2">
        <p className="mb-1 truncate text-[11px] text-muted-foreground">{file.file_name}</p>
        <audio controls preload="metadata" src={url} onError={() => setBroken(true)} className="h-9 max-w-full" aria-label={`Voice clip: ${file.file_name}`} />
      </div>
    );
  }
  if (file.mime_type?.startsWith('video/') && !broken && !unavailable) {
    return (
      <div className="max-w-full overflow-hidden rounded-md border border-border bg-card">
        <video controls preload="metadata" src={url} onError={() => setBroken(true)} className="max-h-72 max-w-full" aria-label={`Video clip: ${file.file_name}`} />
        <p className="truncate px-2 py-1 text-[11px] text-muted-foreground">{file.file_name}</p>
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onPreview}
      aria-label={`Preview ${file.file_name}`}
      className="flex w-64 items-center gap-2.5 rounded-md border border-border bg-card px-3 py-2 text-left hover:bg-muted/50"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-primary/10 text-primary">
        <FileText className="h-4 w-4" aria-hidden />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium">{file.file_name}</span>
        <span className="block text-[11px] text-muted-foreground">{unavailable ? 'Not available right now' : formatBytes(file.size_bytes)}</span>
      </span>
    </button>
  );
}

function groupReactions(reactions: ChatMessage['reactions'], meId?: string) {
  const map = new Map<string, string[]>();
  for (const r of reactions) map.set(r.emoji, [...(map.get(r.emoji) ?? []), r.user_id]);
  return [...map.entries()].map(([emoji, userIds]) => ({ emoji, userIds, mine: meId ? userIds.includes(meId) : false }));
}

interface ProposedTask {
  project_id: string;
  project_key: string;
  project_name: string;
  title: string;
  assignee_id: string | null;
  assignee_name: string | null;
  due_date: string | null;
  priority: 'urgent' | 'high' | 'medium' | 'low' | 'none';
}

/** Tasks the assistant suggested. Only the person who asked can create them, and it goes through RLS as them. */
function ProposedTasks({ message, canCreate }: { message: ChatMessage; canCreate: boolean }) {
  const proposals = (message.metadata?.proposed_tasks as ProposedTask[] | undefined) ?? [];
  const storageKey = `flow.assistant.created.${message.id}`;
  const [created, setCreated] = useState<Record<number, { id: string; label: string }>>(() => {
    try {
      return JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    } catch {
      return {};
    }
  });
  const createTask = useCreateTask();
  if (proposals.length === 0) return null;

  const create = async (task: ProposedTask, index: number) => {
    try {
      const row = await createTask.mutateAsync({
        projectId: task.project_id,
        title: task.title,
        assigneeId: task.assignee_id,
        dueDate: task.due_date,
        priority: task.priority,
      });
      const next = { ...created, [index]: { id: row.id, label: `${task.project_key}-${row.number}` } };
      setCreated(next);
      localStorage.setItem(storageKey, JSON.stringify(next));
      toast.success(`Created ${task.project_key}-${row.number}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not create the task');
    }
  };

  return (
    <div className="mt-1.5 flex max-w-lg flex-col gap-1.5">
      {proposals.map((task, index) => {
        const done = created[index];
        return (
          <div key={index} className="flex items-center gap-3 rounded-md border border-border bg-card px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium">{task.title}</p>
              <p className="truncate text-[11px] text-muted-foreground">
                {task.project_name}
                {task.assignee_name ? ` · ${task.assignee_name}` : ''}
                {task.due_date ? ` · due ${task.due_date}` : ''}
                {task.priority !== 'none' ? ` · ${task.priority}` : ''}
              </p>
            </div>
            {done ? (
              <Link
                to={`/projects/${task.project_id}?task=${done.id}`}
                className="flex shrink-0 items-center gap-1 text-[12px] font-medium text-primary hover:underline"
              >
                <Check className="h-3.5 w-3.5" /> {done.label}
              </Link>
            ) : canCreate ? (
              <button
                type="button"
                disabled={createTask.isPending}
                onClick={() => void create(task, index)}
                className="flex h-7 shrink-0 items-center gap-1 rounded-md bg-primary px-2.5 text-[12px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
              >
                <Plus className="h-3.5 w-3.5" /> Create task
              </button>
            ) : (
              <span className="shrink-0 text-[11px] text-muted-foreground">Suggested</span>
            )}
          </div>
        );
      })}
    </div>
  );
}
