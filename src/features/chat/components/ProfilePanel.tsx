import { useState } from 'react';
import { format } from 'date-fns';
import { Briefcase, Building2, CalendarDays, Copy, Hash, Mail, MessageSquareText, Phone } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { cn } from '@/lib/utils';
import { useOpenDm } from '../api';
import type { DirectoryPerson } from '../types';
import { PersonAvatar } from './PersonAvatar';
import { InJamMark, PRESENCE_LABEL, StatusEmoji, statusTitle, useInJam, usePresence, useStatus } from '../presence';

/**
 * Clicking somebody's name or photo opens their profile on the side, the way
 * Slack does, instead of a card that disappears the moment the pointer moves.
 */
export function ProfileTrigger({ person, children }: { person?: DirectoryPerson; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!person) return <>{children}</>;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={`Open ${person.full_name}'s profile`}
        className="inline-flex min-w-0 max-w-full items-center rounded-sm text-left outline-none transition-opacity hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring"
      >
        {children}
      </button>
      {open ? <ProfilePanel person={person} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

export function ProfilePanel({ person, onClose }: { person: DirectoryPerson; onClose: () => void }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const openDm = useOpenDm();
  const presence = usePresence(person.user_id);
  const status = useStatus(person.user_id);
  const inJam = useInJam(person.user_id);
  const active = person.status === 'active';
  const self = person.user_id === user?.id;
  const statusText = statusTitle(status);

  const messageThem = async () => {
    try {
      const id = await openDm.mutateAsync([person.user_id]);
      onClose();
      navigate(`/chat/${id}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not open the conversation');
    }
  };

  const copyEmail = async () => {
    if (!person.email) return;
    try {
      await navigator.clipboard.writeText(person.email);
      toast.success('Email copied');
    } catch {
      toast.error('Could not copy the email');
    }
  };

  const joined = person.joining_date ? safeDate(person.joining_date) : null;

  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent
        side="right"
        overlayClassName="bg-black/25 backdrop-blur-[1px]"
        className="w-full gap-0 overflow-y-auto border-l p-0 sm:max-w-[392px]"
      >
        <SheetTitle className="sr-only">{person.full_name}</SheetTitle>

        <div className="h-24 bg-gradient-to-br from-primary/25 via-primary/10 to-transparent" />

        <div className="px-5 pb-6">
          <PersonAvatar person={person} presence={active} className="-mt-11 h-20 w-20 rounded-2xl border-4 border-background text-[22px]" />

          <div className="mt-3 flex items-start gap-1.5">
            <div className="min-w-0 flex-1">
              <h2 className="flex min-w-0 items-center gap-1.5">
                <InJamMark userId={person.user_id} />
                <span className="truncate text-[19px] font-semibold leading-tight">{person.full_name}</span>
                <StatusEmoji userId={person.user_id} className="text-[15px]" />
              </h2>
              <p className="mt-0.5 truncate text-[13px] text-muted-foreground">
                {[person.designation, person.department].filter(Boolean).join(' · ') || 'Team member'}
              </p>
            </div>
          </div>

          <p className="mt-2 flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <span
              className={cn(
                'h-2 w-2 shrink-0 rounded-full',
                !active ? 'border-[1.5px] border-zinc-400 bg-background' : presence === 'active' ? 'bg-emerald-500' : presence === 'away' ? 'bg-amber-400' : 'border-[1.5px] border-zinc-400 bg-background',
              )}
              aria-hidden
            />
            {!active ? 'Deactivated account' : PRESENCE_LABEL[presence]}
            {inJam ? ' · In a Jam' : ''}
          </p>

          {statusText ? (
            <p className="mt-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[12px] text-foreground/90">
              {statusText}
              {status.pausedUntil ? <span className="text-muted-foreground"> · Notifications paused</span> : null}
            </p>
          ) : null}

          {!self && active ? (
            <div className="mt-4 flex items-center gap-2">
              <Button
                className="h-8 flex-1 gap-1.5 text-[12px]"
                disabled={openDm.isPending}
                onClick={() => void messageThem()}
              >
                <MessageSquareText className="h-3.5 w-3.5" aria-hidden />
                Message {person.full_name.split(' ')[0]}
              </Button>
              <Button
                variant="outline"
                size="icon"
                className="h-8 w-8"
                aria-label="Copy email address"
                title="Copy email address"
                disabled={!person.email}
                onClick={() => void copyEmail()}
              >
                <Copy className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </div>
          ) : null}

          <DetailSection title="Contact">
            {person.email ? (
              <DetailRow icon={Mail} label="Email">
                <a href={`mailto:${person.email}`} className="truncate text-primary hover:underline">{person.email}</a>
              </DetailRow>
            ) : (
              <DetailRow icon={Mail} label="Email">
                <span className="text-muted-foreground">Not available</span>
              </DetailRow>
            )}
            {person.phone ? (
              <DetailRow icon={Phone} label="Phone">
                <a href={`tel:${person.phone}`} className="truncate text-primary hover:underline">{person.phone}</a>
              </DetailRow>
            ) : null}
          </DetailSection>

          <DetailSection title="Work">
            {person.designation ? (
              <DetailRow icon={Briefcase} label="Designation">
                <span className="truncate">{person.designation}</span>
              </DetailRow>
            ) : null}
            {person.department ? (
              <DetailRow icon={Building2} label="Department">
                <span className="truncate">{person.department}</span>
              </DetailRow>
            ) : null}
            {person.employee_id ? (
              <DetailRow icon={Hash} label="Staff ID">
                <span className="truncate font-mono text-[12px]">{person.employee_id}</span>
              </DetailRow>
            ) : null}
            {joined ? (
              <DetailRow icon={CalendarDays} label="Joined">
                <span className="truncate">{joined}</span>
              </DetailRow>
            ) : null}
            {!person.designation && !person.department && !person.employee_id && !joined ? (
              <p className="px-1 text-[12px] text-muted-foreground">No work details on file.</p>
            ) : null}
          </DetailSection>

          <DetailSection title="Account">
            <DetailRow icon={Mail} label="Status">
              <span className={active ? 'text-emerald-700 dark:text-emerald-400' : 'text-muted-foreground'}>
                {active ? 'Active member' : person.status === 'locked' ? 'Locked' : 'Deactivated'}
              </span>
            </DetailRow>
          </DetailSection>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function DetailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-5 border-t border-border pt-3.5">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      <div className="mt-2 space-y-2">{children}</div>
    </section>
  );
}

function DetailRow({ icon: Icon, label, children }: { icon: typeof Mail; label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-[13px]">
      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="sr-only">{label}</span>
      <span className="min-w-0 flex-1 truncate" title={label}>{children}</span>
    </div>
  );
}

function safeDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : format(date, 'd MMM yyyy');
}
