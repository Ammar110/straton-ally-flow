import type { DirectoryPerson } from '../types';
import { activityLabel, type ActivityView } from '../activity-format';
import { PersonAvatar } from './PersonAvatar';

export function TypingIndicator({ activities, byId }: { activities: ActivityView[]; byId: Map<string, DirectoryPerson> }) {
  const people = [...new Map(activities.map((activity) => [activity.userId, activity])).values()];
  const label = people.length === 1
    ? activityLabel(people[0], byId)
    : people.length === 2
      ? `${activityLabel(people[0], byId)} · ${activityLabel(people[1], byId)}`
      : `${people.length} people are active`;

  return (
    <div className="flex h-7 items-center px-1" role="status" aria-live="polite" aria-atomic="true">
      {people.length > 0 ? (
        <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
          <PersonAvatar tinted person={byId.get(people[0].userId)} className="h-5 w-5 rounded-full ring-1 ring-border" />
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
