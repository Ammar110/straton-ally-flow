import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { Building2, Mail, MessageSquareText } from 'lucide-react';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { useOpenDm } from '../api';
import type { DirectoryPerson } from '../types';
import { PersonAvatar } from './PersonAvatar';
import { InJamMark, PRESENCE_LABEL, StatusEmoji, usePresence } from '../presence';

/**
 * Who is this? Hovering a name or avatar shows the employee record: role,
 * department, company email and whether they are around right now.
 */
export function ProfileHoverCard({ person, children }: { person?: DirectoryPerson; children: React.ReactNode }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const openDm = useOpenDm();
  const presence = usePresence(person?.user_id);
  if (!person) return <>{children}</>;

  const messageThem = async () => {
    try {
      const id = await openDm.mutateAsync([person.user_id]);
      navigate(`/chat/${id}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not open the conversation');
    }
  };

  return (
    <HoverCard openDelay={180} closeDelay={90}>
      <HoverCardTrigger asChild>
        <span className="inline-flex min-w-0 cursor-default rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">{children}</span>
      </HoverCardTrigger>
      <HoverCardContent align="start" className="w-80 p-0">
        <div className="flex items-start gap-3 p-3">
          <PersonAvatar person={person} presence className="h-12 w-12 rounded-lg" />
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1.5 text-[14px] font-semibold leading-tight">
              <InJamMark userId={person.user_id} />
              <span className="truncate">{person.full_name}</span>
              <StatusEmoji userId={person.user_id} className="shrink-0" />
            </p>
            <p className="mt-0.5 truncate text-[12px] text-muted-foreground">
              {[person.designation, person.department].filter(Boolean).join(' · ') || 'Team member'}
            </p>
            <p className="mt-1 text-[11px] font-medium text-muted-foreground">
              {person.status === 'inactive' ? 'Deactivated account' : PRESENCE_LABEL[presence]}
            </p>
          </div>
        </div>
        <dl className="space-y-1.5 border-t border-border px-3 py-2.5 text-[12px]">
          <div className="flex items-center gap-2">
            <Mail className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <dt className="sr-only">Company email</dt>
            <dd className="min-w-0">
              <a href={`mailto:${person.email}`} className="truncate text-primary hover:underline">{person.email}</a>
            </dd>
          </div>
          {person.department ? (
            <div className="flex items-center gap-2">
              <Building2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <dt className="sr-only">Department</dt>
              <dd className="truncate text-foreground/80">{person.department}</dd>
            </div>
          ) : null}
        </dl>
        {person.user_id !== user?.id && person.status === 'active' ? (
          <div className="border-t border-border p-2">
            <Button size="sm" className="h-7 w-full gap-1.5 text-[12px]" variant="outline" disabled={openDm.isPending} onClick={() => void messageThem()}>
              <MessageSquareText className="h-3.5 w-3.5" /> Message {person.full_name.split(' ')[0]}
            </Button>
          </div>
        ) : null}
      </HoverCardContent>
    </HoverCard>
  );
}
