/** An invitation to a Jam, from the notification that announced it. */
export interface JamInvite {
  id: string;
  channelId: string;
  roomSid: string;
  callerId: string | null;
  callerName: string;
  /** Direct conversations ring. In a channel it is only a notice. */
  ring: boolean;
  channelName: string | null;
}

const EVENT = 'flow:jam-invite';
/** An invitation seen late, for example after the computer woke up, no longer rings. */
const FRESH_MS = 60_000;

export interface JamNotification {
  id?: string;
  title?: string;
  actor_id?: string | null;
  action_url?: string | null;
  created_at?: string;
  metadata?: Record<string, unknown> | null;
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);

export function readInvite(row: JamNotification, now = Date.now()): JamInvite | null {
  const m = row.metadata ?? {};
  const channelId = text(m.chat_channel_id);
  const roomSid = text(m.huddle_room_sid);
  if (!row.id || !channelId || !roomSid) return null;
  if (row.created_at && now - Date.parse(row.created_at) > FRESH_MS) return null;
  return {
    id: row.id,
    channelId,
    roomSid,
    callerId: text(m.caller_id) ?? row.actor_id ?? null,
    callerName: text(m.caller_name) ?? 'A teammate',
    ring: m.ring === true,
    channelName: text(m.channel_name),
  };
}

export const announceInvite = (invite: JamInvite) => window.dispatchEvent(new CustomEvent(EVENT, { detail: invite }));

export function onInvite(handler: (invite: JamInvite) => void) {
  const listener = (event: Event) => handler((event as CustomEvent<JamInvite>).detail);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

export const jamHref = (channelId: string, roomSid: string) => `/chat/${channelId}?jam=join&room=${encodeURIComponent(roomSid)}`;

/** Invitation links: new ones say jam, older ones huddle. */
export const invitedRoom = (params: URLSearchParams) =>
  params.get('jam') === 'join' || params.get('huddle') === 'join' ? params.get('room') : null;

// Answering in one tab stops the ringing in the others.
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('flow-jam');
export const tellOtherTabs = (roomSid: string) => channel?.postMessage({ answered: roomSid });
export function onAnsweredElsewhere(handler: (roomSid: string) => void) {
  const listener = (event: MessageEvent) => typeof event.data?.answered === 'string' && handler(event.data.answered);
  channel?.addEventListener('message', listener);
  return () => channel?.removeEventListener('message', listener);
}

let inJam = 0;
/** While in a Jam another call shows up, but doesn't ring into the conversation. */
export const enterJam = () => {
  inJam += 1;
  return () => {
    inJam -= 1;
  };
};
export const isInJam = () => inJam > 0;
