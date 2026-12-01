import { useMemo, useState } from 'react';
import { Bookmark, Forward, Hash, Pin } from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';
import { channelLabel, tokensToNames } from '../format';
import { getChatFileLink, useDirectory, useMyChannels, useOpenDm, useSendMessage } from '../api';
import { usePinnedMessages, useSavedMessages } from '../message-tools';
import type { ChatMessage } from '../types';

const MAX_FILE_BYTES = 25 * 1024 * 1024;

export function ForwardMessageDialog({ message, onClose }: { message: ChatMessage; onClose: () => void }) {
  const { user } = useAuth();
  const { data: channels = [] } = useMyChannels();
  const { byId, people } = useDirectory();
  const send = useSendMessage();
  const openDm = useOpenDm();
  const [targetId, setTargetId] = useState('');
  const [query, setQuery] = useState('');
  const [note, setNote] = useState('');
  const author = message.user_id ? byId.get(message.user_id)?.full_name ?? 'Former member' : 'Flow';
  const available = useMemo(() => channels.filter((channel) => {
    if (channel.kind === 'dm' && (channel.dm_user_ids ?? []).some((id) => id !== user?.id && byId.get(id)?.status !== 'active')) return false;
    if (channel.posting_policy === 'managers' && user?.accessRole !== 'admin' && user?.accessRole !== 'manager') return false;
    return channelLabel(channel, byId, user?.id).toLowerCase().includes(query.toLowerCase());
  }), [channels, byId, user?.id, user?.accessRole, query]);
  const availablePeople = useMemo(() => people.filter((person) => person.user_id !== user?.id && person.status === 'active' && person.full_name.toLowerCase().includes(query.toLowerCase())).slice(0, 12), [people, user?.id, query]);

  const submit = async () => {
    if (!targetId || !user) return;
    try {
      const files: File[] = [];
      for (const attachment of message.message_attachments) {
        if ((attachment.size_bytes ?? 0) > MAX_FILE_BYTES) throw new Error(`${attachment.file_name} is too large to forward.`);
        const link = await getChatFileLink(attachment.storage_path);
        if (!link) throw new Error(`${attachment.file_name} is unavailable.`);
        const response = await fetch(link.url);
        if (!response.ok) throw new Error(`Could not copy ${attachment.file_name}.`);
        const blob = await response.blob();
        if (blob.size > MAX_FILE_BYTES) throw new Error(`${attachment.file_name} is too large to forward.`);
        files.push(new File([blob], attachment.file_name, { type: attachment.mime_type ?? blob.type }));
      }
      const channelId = targetId.startsWith('user:') ? await openDm.mutateAsync([targetId.slice(5)]) : targetId;
      await send.mutateAsync({
        channelId,
        body: [note.trim(), tokensToNames(message.body, byId)].filter(Boolean).join('\n\n') || 'Shared a file',
        mentions: [],
        files,
        metadata: { forwarded_from: { author, channel_id: message.channel_id, message_id: message.id } },
      });
      toast.success('Message forwarded');
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not forward message');
    }
  };

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-lg">
      <DialogHeader><DialogTitle className="flex items-center gap-2"><Forward className="h-4 w-4 text-primary" />Forward message</DialogTitle><DialogDescription>Send a copy of this message and its files to another conversation.</DialogDescription></DialogHeader>
      <div className="rounded-lg border border-border bg-muted/30 p-3 text-sm"><p className="mb-1 text-xs font-semibold text-muted-foreground">{author}</p><p className="line-clamp-3 whitespace-pre-wrap">{tokensToNames(message.body, byId) || `${message.message_attachments.length} file(s)`}</p></div>
      <div className="space-y-2"><label htmlFor="forward-search" className="text-xs font-semibold">Choose a conversation</label><Input id="forward-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search channels and people" /><div className="max-h-48 overflow-y-auto rounded-md border border-border p-1" role="radiogroup" aria-label="Forward destination">{available.map((channel) => <button key={channel.id} type="button" role="radio" aria-checked={targetId === channel.id} onClick={() => setTargetId(channel.id)} className={`flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-sm hover:bg-muted ${targetId === channel.id ? 'bg-primary/10 text-primary' : ''}`}><Hash className="h-4 w-4 shrink-0" /><span className="truncate">{channelLabel(channel, byId, user?.id)}</span></button>)}{availablePeople.map((person) => <button key={person.user_id} type="button" role="radio" aria-checked={targetId === `user:${person.user_id}`} onClick={() => setTargetId(`user:${person.user_id}`)} className={`flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-sm hover:bg-muted ${targetId === `user:${person.user_id}` ? 'bg-primary/10 text-primary' : ''}`}><span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-semibold text-primary">{person.full_name.slice(0, 1)}</span><span className="truncate">{person.full_name}</span></button>)}{!available.length && !availablePeople.length ? <p className="p-3 text-xs text-muted-foreground">No conversations found.</p> : null}</div></div>
      <div className="space-y-1.5"><label htmlFor="forward-note" className="text-xs font-semibold">Add a note <span className="font-normal text-muted-foreground">(optional)</span></label><Textarea id="forward-note" value={note} onChange={(event) => setNote(event.target.value)} rows={2} maxLength={1000} placeholder="Why are you sharing this?" /></div>
      <DialogFooter><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={() => void submit()} disabled={!targetId || send.isPending}>{send.isPending ? 'Forwarding…' : 'Forward'}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}

function MessageRows({ messages, onClose }: { messages: ChatMessage[]; onClose: () => void }) {
  const { byId } = useDirectory();
  const { data: channels = [] } = useMyChannels();
  return <div className="max-h-[55vh] divide-y divide-border overflow-y-auto">{messages.filter((message) => !message.deleted_at).map((message) => {
    const channel = channels.find((item) => item.id === message.channel_id);
    return <Link key={message.id} to={`/chat/${message.channel_id}${message.parent_id ? `?thread=${message.parent_id}` : ''}#m-${message.id}`} onClick={onClose} className="block px-1 py-3 hover:bg-muted/50"><p className="mb-1 flex items-center gap-2 text-xs text-muted-foreground"><Hash className="h-3.5 w-3.5" />{channel ? channelLabel(channel, byId) : 'Conversation'} · {message.user_id ? byId.get(message.user_id)?.full_name ?? 'Former member' : 'Flow'}</p><p className="line-clamp-2 text-sm">{tokensToNames(message.body, byId) || `${message.message_attachments.length} file(s)`}</p></Link>;
  })}</div>;
}

export function SavedMessagesDialog({ onClose }: { onClose: () => void }) {
  const saved = useSavedMessages();
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}><DialogContent className="sm:max-w-xl"><DialogHeader><DialogTitle className="flex items-center gap-2"><Bookmark className="h-4 w-4 text-primary" />Saved messages</DialogTitle><DialogDescription>Messages you saved for later.</DialogDescription></DialogHeader>{saved.isLoading ? <p className="py-8 text-center text-sm text-muted-foreground">Loading saved messages…</p> : saved.isError ? <p role="alert" className="py-8 text-center text-sm text-destructive">Could not load saved messages.</p> : saved.data?.length ? <MessageRows messages={saved.data.map((row) => row.message!)} onClose={onClose} /> : <p className="py-8 text-center text-sm text-muted-foreground">No saved messages yet.</p>}</DialogContent></Dialog>;
}

export function PinnedMessagesDialog({ channelId, onClose }: { channelId: string; onClose: () => void }) {
  const pins = usePinnedMessages(channelId);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}><DialogContent className="sm:max-w-xl"><DialogHeader><DialogTitle className="flex items-center gap-2"><Pin className="h-4 w-4 text-primary" />Pinned messages</DialogTitle><DialogDescription>Messages pinned in this conversation.</DialogDescription></DialogHeader>{pins.isLoading ? <p className="py-8 text-center text-sm text-muted-foreground">Loading pinned messages…</p> : pins.isError ? <p role="alert" className="py-8 text-center text-sm text-destructive">Could not load pinned messages.</p> : pins.data?.length ? <MessageRows messages={pins.data} onClose={onClose} /> : <p className="py-8 text-center text-sm text-muted-foreground">No pinned messages yet.</p>}</DialogContent></Dialog>;
}
