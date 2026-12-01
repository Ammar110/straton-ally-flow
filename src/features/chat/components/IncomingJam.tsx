import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Headphones, Phone, PhoneOff } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import { useDirectory } from '../api';
import { chime, startRinging } from '../ringtone';
import { isInJam, jamHref, onAnsweredElsewhere, onInvite, tellOtherTabs, type JamInvite } from '../jam-invite';
import { JamRequestError, jamRequest } from '../jam-api';
import { PresenceDot } from '../presence';
import { PersonAvatar } from './PersonAvatar';

const RING_MS = 45_000;
const CHECK_MS = 3_000;

/** Shows and rings calls wherever in Flow the person is. */
export function IncomingJam() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [calls, setCalls] = useState<JamInvite[]>([]);
  const remove = useCallback((roomSid: string) => setCalls((all) => all.filter((c) => c.roomSid !== roomSid)), []);

  useEffect(
    () =>
      onInvite((invite) => {
        if (invite.ring) {
          setCalls((all) => (all.some((c) => c.roomSid === invite.roomSid) ? all : [...all, invite]));
          return;
        }
        chime();
        toast(`${invite.callerName} started a Jam`, {
          id: invite.roomSid,
          description: invite.channelName ? `In #${invite.channelName}` : undefined,
          icon: <Headphones className="h-4 w-4" />,
          duration: 12_000,
          action: { label: 'Join', onClick: () => navigate(jamHref(invite.channelId, invite.roomSid)) },
        });
      }),
    [navigate],
  );
  useEffect(() => onAnsweredElsewhere(remove), [remove]);

  if (!user || calls.length === 0) return null;
  return createPortal(
    // Above dialogs, and clickable although an open dialog blocks the rest of the page.
    <div className="pointer-events-auto fixed right-4 top-4 z-[100] flex w-[min(360px,calc(100vw-2rem))] flex-col gap-3">
      {calls.map((invite) => (
        <Call key={invite.roomSid} invite={invite} onClose={() => remove(invite.roomSid)} />
      ))}
    </div>,
    document.body,
  );
}

function Call({ invite, onClose }: { invite: JamInvite; onClose: () => void }) {
  const { session } = useAuth();
  const { byId } = useDirectory();
  const navigate = useNavigate();
  const person = invite.callerId ? byId.get(invite.callerId) : undefined;
  const name = person?.full_name ?? invite.callerName;
  const latest = useRef({ onClose, token: session?.access_token, name });
  latest.current = { onClose, token: session?.access_token, name };

  useEffect(() => {
    if (isInJam()) {
      chime();
      return;
    }
    return startRinging();
  }, []);

  useEffect(() => {
    const missed = () => {
      toast(`You missed a Jam from ${latest.current.name}`, { icon: <Headphones className="h-4 w-4" /> });
      latest.current.onClose();
    };
    const timeout = setTimeout(missed, RING_MS);
    // The caller may give up, or the Jam may end, before this is answered.
    const check = setInterval(async () => {
      const { token } = latest.current;
      if (!token) return;
      try {
        const status = await jamRequest<{ active: boolean; roomSid: string | null }>(invite.channelId, token);
        if (!status.active || status.roomSid !== invite.roomSid) missed();
      } catch (error) {
        // Not a member any more, or the conversation is gone. Other problems may pass.
        if (error instanceof JamRequestError && (error.status === 403 || error.status === 404)) latest.current.onClose();
      }
    }, CHECK_MS);
    return () => {
      clearTimeout(timeout);
      clearInterval(check);
    };
  }, [invite.channelId, invite.roomSid]);

  const answer = (join: boolean) => {
    tellOtherTabs(invite.roomSid);
    void supabase.from('work_notifications').update({ is_read: true }).eq('id', invite.id).then(() => {});
    onClose();
    if (join) navigate(jamHref(invite.channelId, invite.roomSid));
  };

  return (
    <div role="alertdialog" aria-label={`${name} is calling`} className="overflow-hidden rounded-2xl border border-white/10 bg-[#1a1d29] text-white shadow-2xl duration-300 animate-in fade-in slide-in-from-top-4">
      <div className="flex items-center gap-3 px-4 pb-3 pt-4">
        <span className="relative shrink-0">
          <span className="absolute -inset-1 animate-ping rounded-xl bg-emerald-400/30 [animation-duration:1.6s]" aria-hidden />
          <PersonAvatar person={person} className="relative h-11 w-11 rounded-xl" />
          <PresenceDot userId={invite.callerId} className="absolute -bottom-0.5 -right-0.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold">{name}</p>
          <p className="flex items-center gap-1.5 text-[12px] text-white/65">
            <Headphones className="h-3.5 w-3.5" aria-hidden /> is inviting you to a Jam
          </p>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 p-3 pt-1">
        <button
          type="button"
          onClick={() => answer(false)}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-white/10 text-[13px] font-semibold transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        >
          <PhoneOff className="h-4 w-4 text-rose-300" aria-hidden /> Not now
        </button>
        <button
          type="button"
          onClick={() => answer(true)}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-emerald-600 text-[13px] font-semibold transition hover:bg-emerald-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
        >
          <Phone className="h-4 w-4" aria-hidden /> Join
        </button>
      </div>
    </div>
  );
}
