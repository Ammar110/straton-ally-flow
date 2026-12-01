import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, BellOff, ListX, MoreHorizontal, Star } from 'lucide-react';
import { toast } from 'sonner';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { useSetChatHidden, useUpdateMembership } from '../api';
import type { ChannelSummary } from '../types';

/** Options for one row of the chat list. Must sit next to the row's link, never inside it. */
export function ChatRowMenu({ channel, label, active }: { channel: ChannelSummary; label: string; active: boolean }) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const updateMembership = useUpdateMembership();
  const setHidden = useSetChatHidden();

  const update = (patch: { starred?: boolean; muted?: boolean }) =>
    void updateMembership.mutateAsync({ channelId: channel.id, patch }).catch(() => toast.error('Could not update this chat'));

  const remove = async () => {
    // Leave the conversation first: opening a removed chat puts it back on the list.
    if (active) navigate('/chat', { replace: true });
    // Awaited rather than passed as callbacks, which are dropped once this row is gone.
    try {
      await setHidden.mutateAsync({ channelId: channel.id, hidden: true });
      toast.success('Removed from your list', {
        description: 'Nothing was deleted. It comes back with the next message, or when you open it from search.',
        action: { label: 'Undo', onClick: () => setHidden.mutate({ channelId: channel.id, hidden: false }) },
      });
    } catch {
      toast.error('Could not remove this chat');
    }
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Options for ${label}`}
          className={cn(
            'absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/row:opacity-100 [@media(hover:none)]:h-8 [@media(hover:none)]:w-8 [@media(hover:none)]:opacity-100',
            open ? 'bg-background text-foreground opacity-100' : 'opacity-0',
          )}
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" collisionPadding={8} className="w-52">
        <DropdownMenuItem onSelect={() => update({ starred: !channel.starred })}>
          <Star className={cn('mr-2 h-4 w-4', channel.starred && 'fill-amber-400 text-amber-400')} aria-hidden />
          {channel.starred ? 'Unstar' : 'Star'}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => update({ muted: !channel.muted })}>
          {channel.muted ? <Bell className="mr-2 h-4 w-4" aria-hidden /> : <BellOff className="mr-2 h-4 w-4" aria-hidden />}
          {channel.muted ? 'Unmute' : 'Mute'}
        </DropdownMenuItem>
        {channel.kind === 'dm' ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void remove()}>
              <ListX className="mr-2 h-4 w-4" aria-hidden /> Remove from list
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
