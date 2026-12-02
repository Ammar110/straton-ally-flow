import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { LiveKitRoom, ParticipantTile, RoomAudioRenderer, VideoTrack, useLocalParticipant, useParticipants, useRoomContext, useTracks, type TrackReference } from '@livekit/components-react';
import { DisconnectReason, Track } from 'livekit-client';
import { Camera, CameraOff, ChevronDown, Expand, Headphones, Link2, Loader2, Maximize2, MessageSquare, Mic, MicOff, Minimize2, MonitorUp, PhoneOff, Send, Shrink, Users, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { useChannelMessages, useDirectory, useSendMessage } from './api';
import { useChatSocket } from './useChatSocket';
import { cn } from '@/lib/utils';
import { enterJam, jamHref } from './jam-invite';
import { expandJam, leaveJam, setJamConnected } from './jam-store';
import { useJamWindow } from './useJamWindow';
import { initialsOf } from './components/PersonAvatar';
import { JamRequestError, jamRequest, type JamCredentials, type JamTarget } from './jam-api';
import '@livekit/components-styles';

const LOST: Partial<Record<DisconnectReason, string>> = {
  [DisconnectReason.DUPLICATE_IDENTITY]: 'You joined this Jam in another window.',
  [DisconnectReason.PARTICIPANT_REMOVED]: 'You were removed from the Jam.',
  [DisconnectReason.ROOM_DELETED]: 'The Jam has ended.',
};

/**
 * One Jam, over the page or as a small window. Both are the same elements in the
 * same place: anything else would end the call when switching between them.
 */
export function JamSession({ target, expanded }: { target: JamTarget; expanded: boolean }) {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [credentials, setCredentials] = useState<JamCredentials | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const announced = useRef(false);
  const connected = useRef(false);
  // The token changes every hour. That must not end a Jam that is going on.
  const token = useRef(session?.access_token);
  token.current = session?.access_token;
  const signedIn = Boolean(session?.access_token);
  useEffect(() => enterJam(), []);
  const { backdropRef, frameRef, position } = useJamWindow(expanded);

  useEffect(() => {
    let cancelled = false;
    connected.current = false;
    setCredentials(null);
    setError(null);
    if (!signedIn || !token.current) { setError('Sign in to join this Jam'); return; }
    void jamRequest<JamCredentials>(target.channelId, token.current, 'POST', target.expectedRoomSid ? { expectedRoomSid: target.expectedRoomSid } : undefined)
      .then((value) => { if (!cancelled) setCredentials(value); })
      .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Could not join Jam'); });
    return () => { cancelled = true; };
  }, [target.channelId, target.expectedRoomSid, signedIn, attempt]);

  const leave = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['chat', 'jam', target.channelId] });
    leaveJam(target);
  }, [queryClient, target]);

  // Stable: LiveKit connects again whenever one of these is a new function.
  const onConnected = useCallback(() => {
    connected.current = true;
    setJamConnected(target, true);
    if (!target.announceOnConnect || announced.current || !token.current) return;
    announced.current = true;
    void (async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await jamRequest<{ announced: boolean }>(target.channelId, token.current!, 'POST', undefined, '/announce');
          return;
        } catch (reason) {
          if (reason instanceof JamRequestError && reason.status === 409 && attempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 700));
            continue;
          }
          toast.error(reason instanceof Error ? reason.message : 'Could not notify the conversation');
          return;
        }
      }
    })();
  }, [target]);
  const onDisconnected = useCallback((reason?: DisconnectReason) => {
    // Never connected: say so, instead of closing without a word.
    if (!connected.current) return setError((current) => current ?? 'The connection to the Jam failed. Check your network and try again.');
    if (reason !== DisconnectReason.CLIENT_INITIATED) toast((reason && LOST[reason]) || 'The connection to the Jam was lost.', { icon: <Headphones className="h-4 w-4" /> });
    leave();
  }, [leave]);
  const onError = useCallback((reason: Error) => {
    setJamConnected(target, false);
    setError(reason.message || 'Connection failed');
  }, [target]);

  return createPortal(
    <div
      ref={backdropRef}
      onClick={(event) => { if (expanded && event.target === event.currentTarget) expandJam(false); }}
      className={cn('fixed z-[60]', expanded ? 'pointer-events-auto inset-0 flex items-center justify-center bg-black/70 duration-200 animate-in fade-in-0' : 'pointer-events-none bottom-[4.5rem] left-3 md:bottom-4 md:left-[4.5rem]')}
      style={expanded || !position ? undefined : { left: position.left, bottom: position.bottom }}
    >
      <div
        ref={frameRef}
        tabIndex={-1}
        role={expanded ? 'dialog' : 'region'}
        aria-modal={expanded || undefined}
        aria-label={`${target.title}, Jam`}
        className={cn('pointer-events-auto flex flex-col overflow-hidden rounded-2xl border shadow-2xl outline-none', expanded ? 'h-[min(94vh,900px)] w-[min(98vw,1440px)] border-border bg-background' : 'w-[17rem] border-white/10 bg-[#181d25] text-white')}
      >
        {expanded ? (
          <div className="flex shrink-0 items-center gap-3 border-b border-border px-5 py-3.5">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><Headphones className="size-5" /></span>
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-[15px] font-semibold">{target.title} <span className="font-normal text-muted-foreground">/ Jam</span></h2>
              <p className="truncate text-xs text-muted-foreground">Talk, present, and keep the conversation together.</p>
            </div>
            <Button variant="outline" size="sm" className="shrink-0 gap-1.5" onClick={() => expandJam(false)} title="Keep talking and use the rest of Flow (Esc)" aria-label="Minimize Jam">
              <ChevronDown className="size-4" /> Minimize
            </Button>
          </div>
        ) : (
          <div data-jam-handle onDoubleClick={() => expandJam(true)} className="flex shrink-0 cursor-grab touch-none select-none items-center gap-2 px-3 py-2 active:cursor-grabbing">
            <Headphones className="size-4 shrink-0 text-emerald-400" aria-hidden />
            <p className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={target.title}>{target.title}</p>
            <button type="button" onClick={() => expandJam(true)} aria-label="Open Jam" title="Open Jam" className="flex size-7 shrink-0 items-center justify-center rounded-lg text-white/75 transition hover:bg-white/10 hover:text-white"><Maximize2 className="size-4" /></button>
          </div>
        )}
        {error ? (
          <div className={cn('flex flex-1 flex-col items-center justify-center gap-4 text-center', expanded ? 'p-8' : 'px-3 pb-3 text-foreground [&_h3]:text-white [&_p]:text-white/65')}>
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-destructive/10 text-destructive"><Headphones className="h-7 w-7" /></div>
            <div><h3 className="font-semibold">Could not open this Jam</h3><p className="mt-1 max-w-sm text-sm text-muted-foreground">{error}</p></div>
            <div className="flex gap-2"><Button variant="outline" onClick={leave}>Close</Button><Button onClick={() => setAttempt((value) => value + 1)}>Try again</Button></div>
          </div>
        ) : credentials ? (
          <LiveKitRoom
            token={credentials.token}
            serverUrl={credentials.url}
            connect
            audio
            video={false}
            onConnected={onConnected}
            onDisconnected={onDisconnected}
            onError={onError}
            className="flex min-h-0 flex-1 flex-col"
          >
            <RoomAudioRenderer />
            <JamStage target={target} maxParticipants={credentials.maxParticipants} expanded={expanded} onLeave={leave} />
          </LiveKitRoom>
        ) : (
          <div className={cn('flex flex-1 items-center justify-center gap-3 text-sm text-muted-foreground', expanded ? 'flex-col' : 'p-4')}><Loader2 className="h-6 w-6 animate-spin text-primary" />Connecting to Jam…</div>
        )}
      </div>
    </div>,
    document.body,
  );
}

function JamStage({ target, maxParticipants, expanded, onLeave }: { target: JamTarget; maxParticipants: number; expanded: boolean; onLeave: () => void }) {
  const participants = useParticipants();
  const screenTracks = useTracks([Track.Source.ScreenShare]);
  const cameraTracks = useTracks([{ source: Track.Source.Camera, withPlaceholder: true }]);
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled, isScreenShareEnabled } = useLocalParticipant();
  const room = useRoomContext();
  const [chatOpen, setChatOpen] = useState(false);
  // Here, so minimizing does not lose what was typed.
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [selectedTrackKey, setSelectedTrackKey] = useState<string | null>(null);
  const [fitScreen, setFitScreen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const trackKey = (source: Track.Source, identity: string) => `${source}:${identity}`;
  const firstShareKey = screenTracks[0] ? trackKey(Track.Source.ScreenShare, screenTracks[0].participant.identity) : null;

  useEffect(() => {
    if (firstShareKey) setSelectedTrackKey(firstShareKey);
    else setSelectedTrackKey((current) => current?.startsWith(`${Track.Source.ScreenShare}:`) ? null : current);
  }, [firstShareKey]);

  useEffect(() => {
    const syncFullscreen = () => setFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);

  const selectedCamera = cameraTracks.find((track) => trackKey(Track.Source.Camera, track.participant.identity) === selectedTrackKey);
  const focusedScreen = screenTracks.find((track) => trackKey(Track.Source.ScreenShare, track.participant.identity) === selectedTrackKey)
    ?? (selectedCamera ? undefined : screenTracks[0]);
  const focusedCamera = focusedScreen ? undefined : selectedCamera ?? cameraTracks[0];
  const focusedName = (focusedScreen ?? focusedCamera)?.participant.name || 'Teammate';

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement === stageRef.current) await document.exitFullscreen();
      else await stageRef.current?.requestFullscreen();
    } catch {
      toast.error('Fullscreen is not available in this browser');
    }
  };

  const copyInvite = async () => {
    try {
      const roomSid = await room.getSid();
      await navigator.clipboard.writeText(`${window.location.origin}${jamHref(target.channelId, roomSid)}`);
      toast.success('Jam invite link copied');
    } catch {
      toast.error('Could not copy the invite link');
    }
  };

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

  const disconnect = () => {
    void room.disconnect();
    onLeave();
  };

  if (!expanded) {
    const live = (track: (typeof cameraTracks)[number]) => Boolean(track.publication && !track.publication.isMuted);
    // Who speaks, then anybody else with a camera, then the own one.
    const camera = cameraTracks.filter((track) => live(track) && !track.participant.isLocal).sort((a, b) => Number(b.participant.isSpeaking) - Number(a.participant.isSpeaking))[0]
      ?? cameraTracks.find(live);
    const shown = screenTracks.find((track) => !track.participant.isLocal) ?? screenTracks[0];
    return (
      <div className="flex flex-col">
        {shown || camera ? (
          <button type="button" onClick={() => expandJam(true)} aria-label="Open Jam" className="relative mx-2 mb-2 h-36 overflow-hidden rounded-xl border border-white/10 bg-[#090c11]">
            {shown ? <VideoTrack trackRef={shown} className="h-full w-full object-contain" /> : <VideoTrack trackRef={camera as TrackReference} className="h-full w-full object-cover" />}
            <span className="absolute bottom-1 left-1 max-w-[calc(100%-0.5rem)] truncate rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white">{shown ? `${shown.participant.name || 'Teammate'} is presenting` : camera!.participant.name || 'Teammate'}</span>
          </button>
        ) : null}
        <ul className="flex items-center gap-1.5 px-3 pb-2" aria-label={`${participants.length} of ${maxParticipants} in the Jam`}>
          {participants.slice(0, 5).map((participant) => (
            <li key={participant.identity} title={participant.isLocal ? 'You' : participant.name || 'Teammate'} className={cn('relative flex size-8 items-center justify-center rounded-lg bg-white/10 text-[11px] font-semibold text-white', participant.isSpeaking && 'ring-2 ring-emerald-400')}>
              <span className="sr-only">{participant.isLocal ? 'You' : participant.name || 'Teammate'}{participant.isSpeaking ? ', speaking' : ''}</span>
              <span aria-hidden>{initialsOf(participant.name)}</span>
              {participant.isMicrophoneEnabled ? null : <MicOff className="absolute -bottom-1 -right-1 size-3.5 rounded-full bg-[#181d25] p-0.5 text-white/70" aria-label="muted" />}
            </li>
          ))}
          {participants.length > 5 ? <li className="text-xs text-white/65">+{participants.length - 5}</li> : null}
        </ul>
        <div className="flex items-center gap-1.5 border-t border-white/10 px-2 py-2">
          <Control compact label={isMicrophoneEnabled ? 'Mute microphone' : 'Turn on microphone'} active={isMicrophoneEnabled} busy={busy === 'microphone'} onClick={() => void toggle('microphone')} icon={isMicrophoneEnabled ? Mic : MicOff} />
          <Control compact label={isCameraEnabled ? 'Turn off camera' : 'Turn on camera'} active={isCameraEnabled} busy={busy === 'camera'} onClick={() => void toggle('camera')} icon={isCameraEnabled ? Camera : CameraOff} />
          <Control compact label={isScreenShareEnabled ? 'Stop sharing screen' : 'Share screen'} active={isScreenShareEnabled} busy={busy === 'screen'} onClick={() => void toggle('screen')} icon={MonitorUp} />
          <button type="button" onClick={disconnect} aria-label="Leave Jam" title="Leave Jam" className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-xl bg-rose-600 px-3 text-xs font-semibold text-white transition hover:bg-rose-500"><PhoneOff className="size-4" />Leave</button>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[#111419] text-white">
        <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-3 sm:px-5">
          <span className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-white/70"><span className="size-2 rounded-full bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,.55)]" />Live now</span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-white/65"><Users className="size-3.5" />{participants.length} of {maxParticipants}</span>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 pb-3 sm:px-5 lg:flex-row">
          <div ref={stageRef} className="jam-presentation group relative flex min-h-[220px] min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#090c11]" onDoubleClick={() => void toggleFullscreen()}>
            <div className="absolute left-3 top-3 z-10 flex items-center gap-2 rounded-lg border border-white/10 bg-black/55 px-2.5 py-1.5 text-xs text-white/85 backdrop-blur-md sm:left-4 sm:top-4">
              {focusedScreen ? <MonitorUp className="size-3.5 text-emerald-300" /> : <Camera className="size-3.5 text-white/60" />}
              <span className="max-w-[42vw] truncate">{focusedScreen ? `${focusedName} is presenting` : focusedName}</span>
            </div>
            <div className="absolute right-3 top-3 z-10 flex items-center gap-1.5 sm:right-4 sm:top-4">
              {focusedScreen ? <button type="button" onClick={() => setFitScreen((value) => !value)} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-black/55 px-2.5 text-xs text-white/85 backdrop-blur-md transition hover:bg-black/75" title={fitScreen ? 'Fill the stage' : 'Fit entire screen'}>{fitScreen ? <Expand className="size-3.5" /> : <Shrink className="size-3.5" />}{fitScreen ? 'Fill' : 'Fit'}</button> : null}
              <button type="button" onClick={() => void toggleFullscreen()} className="flex size-8 items-center justify-center rounded-lg border border-white/10 bg-black/55 text-white/85 backdrop-blur-md transition hover:bg-black/75" aria-label={fullscreen ? 'Exit presentation fullscreen' : 'View presentation fullscreen'} title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}>{fullscreen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}</button>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center p-2 sm:p-4">
              {focusedScreen ? (
                <VideoTrack trackRef={focusedScreen} className="h-full w-full" style={{ objectFit: fitScreen ? 'contain' : 'cover' }} />
              ) : focusedCamera ? (
                <ParticipantTile trackRef={focusedCamera} className="h-full w-full overflow-hidden rounded-xl bg-[#1b212b] [&_video]:h-full [&_video]:w-full [&_video]:object-cover" />
              ) : (
                <div className="flex flex-col items-center gap-3 text-center text-sm text-white/50"><Headphones className="size-8 text-white/25" />Waiting for people to join…</div>
              )}
            </div>
            <p className="absolute bottom-3 left-4 hidden text-[11px] text-white/45 sm:block">Double-click for fullscreen</p>
          </div>

          <div className="flex max-h-28 shrink-0 gap-2 overflow-x-auto pb-1 lg:max-h-none lg:w-44 lg:flex-col lg:overflow-x-hidden lg:overflow-y-auto lg:pb-0" aria-label="Jam participants and shares">
            {screenTracks.map((track) => {
              const key = trackKey(Track.Source.ScreenShare, track.participant.identity);
              return <button type="button" key={key} onClick={() => setSelectedTrackKey(key)} aria-pressed={Boolean(focusedScreen && focusedScreen.participant.identity === track.participant.identity)} className={cn('relative h-24 w-36 shrink-0 overflow-hidden rounded-xl border bg-[#1b212b] text-left transition lg:h-28 lg:w-full', focusedScreen?.participant.identity === track.participant.identity ? 'border-primary ring-2 ring-primary/25' : 'border-white/10 hover:border-white/35')}>
                <ParticipantTile trackRef={track} className="h-full w-full [&_video]:h-full [&_video]:w-full [&_video]:object-contain" />
                <span className="absolute bottom-1 left-1 right-1 truncate rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white"><MonitorUp className="mr-1 inline size-3" />{track.participant.name || 'Screen'}</span>
              </button>;
            })}
            {cameraTracks.map((track) => {
              const key = trackKey(Track.Source.Camera, track.participant.identity);
              return <button type="button" key={key} onClick={() => setSelectedTrackKey(key)} aria-pressed={Boolean(focusedCamera && focusedCamera.participant.identity === track.participant.identity)} className={cn('h-24 w-36 shrink-0 overflow-hidden rounded-xl border bg-[#1b212b] text-left transition lg:h-28 lg:w-full', focusedCamera?.participant.identity === track.participant.identity ? 'border-primary ring-2 ring-primary/25' : 'border-white/10 hover:border-white/35')}>
                <ParticipantTile trackRef={track} className="h-full w-full [&_video]:h-full [&_video]:w-full [&_video]:object-cover" />
              </button>;
            })}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-t border-white/10 bg-[#181d25] px-3 py-3 sm:px-5">
          <Control label={isMicrophoneEnabled ? 'Mute microphone' : 'Turn on microphone'} caption={isMicrophoneEnabled ? 'Mic on' : 'Mic off'} active={isMicrophoneEnabled} busy={busy === 'microphone'} onClick={() => void toggle('microphone')} icon={isMicrophoneEnabled ? Mic : MicOff} />
          <Control label={isCameraEnabled ? 'Turn off camera' : 'Turn on camera'} caption={isCameraEnabled ? 'Video on' : 'Video off'} active={isCameraEnabled} busy={busy === 'camera'} onClick={() => void toggle('camera')} icon={isCameraEnabled ? Camera : CameraOff} />
          <Control label={isScreenShareEnabled ? 'Stop sharing screen' : 'Share screen'} caption={isScreenShareEnabled ? 'Stop share' : 'Share screen'} active={isScreenShareEnabled} busy={busy === 'screen'} onClick={() => void toggle('screen')} icon={MonitorUp} />
          <span className="mx-0.5 hidden h-7 w-px bg-white/10 sm:block" />
          <Control label={chatOpen ? 'Hide Jam chat' : 'Show Jam chat'} caption="Chat" active={chatOpen} onClick={() => setChatOpen(!chatOpen)} icon={MessageSquare} />
          <button type="button" onClick={() => void copyInvite()} className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-medium text-white/75 transition hover:bg-white/10 hover:text-white" aria-label="Copy Jam invite link"><Link2 className="size-4" /><span className="hidden sm:inline">Invite</span></button>
          <button type="button" onClick={disconnect} className="inline-flex h-10 items-center gap-2 rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white transition hover:bg-rose-500"><PhoneOff className="size-4" />Leave</button>
        </div>
      </div>
      {chatOpen ? <JamChat channelId={target.channelId} draft={draft} setDraft={setDraft} onClose={() => setChatOpen(false)} /> : null}
    </div>
  );
}

function Control({ label, caption, active, busy, compact, onClick, icon: Icon }: { label: string; caption?: string; active: boolean; busy?: boolean; compact?: boolean; onClick: () => void; icon: typeof Mic }) {
  return <button type="button" title={label} aria-label={label} aria-pressed={active} disabled={busy} onClick={onClick} className={cn('inline-flex items-center justify-center gap-2 rounded-xl border text-xs font-medium transition disabled:opacity-50', compact ? 'size-9' : 'h-10 px-3', active ? 'border-white/20 bg-white/10 text-white hover:bg-white/15' : 'border-white/10 bg-white/5 text-white/65 hover:bg-white/10 hover:text-white')}>
    {busy ? <Loader2 className="size-4 animate-spin" /> : <Icon className="size-4" />}
    {compact ? null : <span className="hidden sm:inline">{caption}</span>}
  </button>;
}

function JamChat({ channelId, draft, setDraft, onClose }: { channelId: string; draft: string; setDraft: (draft: string) => void; onClose: () => void }) {
  const { user } = useAuth();
  const { byId } = useDirectory();
  const query = useChannelMessages(channelId);
  const send = useSendMessage();
  const socket = useChatSocket();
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

  return <aside className="absolute inset-0 z-10 flex min-h-0 w-full shrink-0 flex-col bg-background md:static md:w-80 md:border-l md:border-border" aria-label="Jam chat">
    <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4 text-sm font-semibold"><MessageSquare className="h-4 w-4 text-primary" />Jam chat<button type="button" onClick={onClose} className="ml-auto rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Close Jam chat"><X className="size-4" /></button></div>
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
      <label className="sr-only" htmlFor="jam-chat-draft">Message this conversation</label>
      <input id="jam-chat-draft" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={4000} placeholder="Message this conversation…" className="h-10 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-[13px] outline-none focus:border-primary" />
      <Button type="submit" size="icon" className="h-10 w-10 shrink-0" disabled={!draft.trim() || send.isPending} aria-label="Send Jam message"><Send className="h-4 w-4" /></Button>
    </form>
  </aside>;
}
