import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { GridLayout, LiveKitRoom, ParticipantTile, RoomAudioRenderer, useLocalParticipant, useParticipants, useRoomContext, useTracks } from '@livekit/components-react';
import { Track } from 'livekit-client';
import { Camera, CameraOff, Headphones, Loader2, MessageSquare, Mic, MicOff, MonitorUp, PhoneOff, Send, Users } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { useChannelMessages, useDirectory, useSendMessage } from './api';
import { useChatSocket } from './useChatSocket';
import { cn } from '@/lib/utils';
import { huddleRequest, type HuddleCredentials, type HuddleTarget } from './huddle-api';
import '@livekit/components-styles';

export function HuddleSession({ target, onLeave }: { target: HuddleTarget; onLeave: () => void }) {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [credentials, setCredentials] = useState<HuddleCredentials | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setCredentials(null);
    setError(null);
    if (!session?.access_token) { setError('Sign in to join this huddle'); return; }
    void huddleRequest<HuddleCredentials>(target.channelId, session.access_token, 'POST')
      .then((value) => { if (!cancelled) setCredentials(value); })
      .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Could not join huddle'); });
    return () => { cancelled = true; };
  }, [target.channelId, session?.access_token, attempt]);

  const leave = () => {
    void queryClient.invalidateQueries({ queryKey: ['chat', 'huddle', target.channelId] });
    onLeave();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) leave(); }}>
      <DialogContent className="flex h-[min(92vh,820px)] max-h-[92vh] w-[min(96vw,1260px)] max-w-none flex-col gap-0 overflow-hidden rounded-2xl border-border bg-background p-0 shadow-2xl" aria-describedby={undefined}>
        <div className="flex shrink-0 items-center gap-3 border-b border-border px-5 py-4 pr-12">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary"><Headphones className="h-5 w-5" /></span>
          <div className="min-w-0">
            <DialogTitle className="truncate text-[15px] font-semibold">Huddle in {target.title}</DialogTitle>
            <p className="text-xs text-muted-foreground">A place to talk, share your screen, and keep the conversation moving.</p>
          </div>
        </div>
        {error ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-destructive/10 text-destructive"><Headphones className="h-7 w-7" /></div>
            <div><h3 className="font-semibold">Could not open this huddle</h3><p className="mt-1 max-w-sm text-sm text-muted-foreground">{error}</p></div>
            <div className="flex gap-2"><Button variant="outline" onClick={leave}>Close</Button><Button onClick={() => setAttempt((value) => value + 1)}>Try again</Button></div>
          </div>
        ) : credentials ? (
          <LiveKitRoom
            token={credentials.token}
            serverUrl={credentials.url}
            connect
            audio
            video={false}
            onDisconnected={leave}
            onError={(reason) => setError(reason.message || 'Connection failed')}
            className="flex min-h-0 flex-1 flex-col"
          >
            <RoomAudioRenderer />
            <HuddleStage target={target} maxParticipants={credentials.maxParticipants} onLeave={leave} />
          </LiveKitRoom>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin text-primary" />Connecting to huddle…</div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function HuddleStage({ target, maxParticipants, onLeave }: { target: HuddleTarget; maxParticipants: number; onLeave: () => void }) {
  const participants = useParticipants();
  const tracks = useTracks([{ source: Track.Source.Camera, withPlaceholder: true }, Track.Source.ScreenShare]);
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled, isScreenShareEnabled } = useLocalParticipant();
  const room = useRoomContext();
  const [chatOpen, setChatOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const toggle = async (control: 'microphone' | 'camera' | 'screen') => {
    setBusy(control);
    try {
      if (control === 'microphone') await localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled);
      if (control === 'camera') await localParticipant.setCameraEnabled(!isCameraEnabled);
      if (control === 'screen') await localParticipant.setScreenShareEnabled(!isScreenShareEnabled);
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : 'Could not access this device');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#101318] text-white">
        <div className="flex shrink-0 items-center justify-between gap-2 px-5 py-3 text-xs text-white/60">
          <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,.65)]" />Live huddle</span>
          <span className="inline-flex items-center gap-1.5"><Users className="h-3.5 w-3.5" />{participants.length} / {maxParticipants}</span>
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden px-3 pb-3 sm:px-5">
          {participants.length ? (
            <GridLayout tracks={tracks} className="h-full w-full gap-2 [--lk-grid-gap:8px]">
              <ParticipantTile className="overflow-hidden rounded-xl border border-white/10 bg-[#1c2129] [&_video]:object-cover" />
            </GridLayout>
          ) : <div className="text-sm text-white/50">Waiting for people to join…</div>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-t border-white/10 bg-[#181c23] px-4 py-3">
          <Control label={isMicrophoneEnabled ? 'Mute microphone' : 'Turn on microphone'} active={isMicrophoneEnabled} busy={busy === 'microphone'} onClick={() => void toggle('microphone')} icon={isMicrophoneEnabled ? Mic : MicOff} />
          <Control label={isCameraEnabled ? 'Turn off camera' : 'Turn on camera'} active={isCameraEnabled} busy={busy === 'camera'} onClick={() => void toggle('camera')} icon={isCameraEnabled ? Camera : CameraOff} />
          <Control label={isScreenShareEnabled ? 'Stop sharing screen' : 'Share screen'} active={isScreenShareEnabled} busy={busy === 'screen'} onClick={() => void toggle('screen')} icon={MonitorUp} />
          <Control label={chatOpen ? 'Hide huddle chat' : 'Show huddle chat'} active={chatOpen} onClick={() => setChatOpen(!chatOpen)} icon={MessageSquare} />
          <button type="button" onClick={() => { void room.disconnect(); onLeave(); }} className="ml-1 inline-flex h-10 items-center gap-2 rounded-xl bg-rose-600 px-4 text-sm font-semibold text-white transition hover:bg-rose-500"><PhoneOff className="h-4 w-4" />Leave</button>
        </div>
      </div>
      {chatOpen ? <HuddleChat channelId={target.channelId} /> : null}
    </div>
  );
}

function Control({ label, active, busy, onClick, icon: Icon }: { label: string; active: boolean; busy?: boolean; onClick: () => void; icon: typeof Mic }) {
  return <button type="button" title={label} aria-label={label} aria-pressed={active} disabled={busy} onClick={onClick} className={cn('inline-flex h-10 w-10 items-center justify-center rounded-xl border transition disabled:opacity-50', active ? 'border-white/20 bg-white/12 text-white hover:bg-white/20' : 'border-white/10 bg-white/5 text-white/65 hover:bg-white/10 hover:text-white')}>
    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />}
  </button>;
}

function HuddleChat({ channelId }: { channelId: string }) {
  const { user } = useAuth();
  const { byId } = useDirectory();
  const query = useChannelMessages(channelId);
  const send = useSendMessage();
  const socket = useChatSocket();
  const [draft, setDraft] = useState('');
  const messages = useMemo(() => (query.data?.pages.flat() ?? []).slice(0, 50).reverse(), [query.data]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const body = draft.trim();
    if (!body || send.isPending) return;
    try {
      const message = await send.mutateAsync({ channelId, body, mentions: [] });
      if (socket?.connected) socket.emit('chat:message:sent', { channelId, parentId: null, messageId: message.id });
      setDraft('');
    } catch (reason) {
      toast.error(reason instanceof Error ? reason.message : 'Could not send message');
    }
  };

  return <aside className="flex max-h-[36vh] min-h-0 w-full shrink-0 flex-col border-t border-border bg-background md:max-h-none md:w-80 md:border-l md:border-t-0" aria-label="Huddle chat">
    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4 text-sm font-semibold"><MessageSquare className="h-4 w-4 text-primary" />Huddle chat</div>
    <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto px-4 py-3">
      <div className="space-y-3">
        {query.isLoading ? <p className="text-xs text-muted-foreground">Loading conversation…</p> : null}
        {!query.isLoading && messages.length === 0 ? <p className="text-xs text-muted-foreground">Messages sent here also appear in the conversation.</p> : null}
        {messages.map((message) => <div key={message.id} className="text-[13px]">
          <div className="flex items-baseline gap-2"><span className="font-semibold">{message.user_id === user?.id ? 'You' : byId.get(message.user_id)?.full_name ?? 'Member'}</span><time className="text-[10px] text-muted-foreground">{new Date(message.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></div>
          <p className="whitespace-pre-wrap break-words text-foreground/80">{message.deleted_at ? 'Message deleted' : message.body}</p>
        </div>)}
      </div>
    </div>
    <form onSubmit={(event) => void submit(event)} className="flex shrink-0 items-end gap-2 border-t border-border p-3">
      <label className="sr-only" htmlFor="huddle-chat-draft">Message this conversation</label>
      <input id="huddle-chat-draft" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={4000} placeholder="Message this conversation…" className="h-10 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-[13px] outline-none focus:border-primary" />
      <Button type="submit" size="icon" className="h-10 w-10 shrink-0" disabled={!draft.trim() || send.isPending} aria-label="Send huddle message"><Send className="h-4 w-4" /></Button>
    </form>
  </aside>;
}
