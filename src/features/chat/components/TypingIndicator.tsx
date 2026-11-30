import type { DirectoryPerson } from '../types';
import { PersonAvatar } from './PersonAvatar';

export function TypingIndicator({ userIds, byId }: { userIds: string[]; byId: Map<string, DirectoryPerson> }) {
  const names = userIds.map((id) => byId.get(id)?.full_name?.trim().split(/\s+/)[0] || 'Someone');
  const label = names.length === 1
    ? `${names[0]} is typing`
    : names.length === 2
      ? `${names[0]} and ${names[1]} are typing`
      : `${names.length} people are typing`;

  return (
    <div className="flex h-7 items-center px-1" role="status" aria-live="polite" aria-atomic="true">
      {names.length > 0 ? (
        <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
          <PersonAvatar person={byId.get(userIds[0])} className="h-5 w-5 rounded-full ring-1 ring-border" />
          <span className="font-medium text-foreground/80">{label}</span>
          <span aria-hidden="true" className="flex items-end gap-0.5 pb-0.5">
            {[0, 1, 2].map((index) => (
              <span key={index} className="h-1 w-1 rounded-full bg-primary/70 motion-safe:animate-bounce" style={{ animationDelay: `${index * 140}ms`, animationDuration: '900ms' }} />
            ))}
          </span>
        </div>
      ) : null}
    </div>
  );
}
