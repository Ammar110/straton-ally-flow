import { Sparkles } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { cn } from '@/lib/utils';
import type { DirectoryPerson } from '../types';
import { PresenceDot } from '../presence';

export function initialsOf(name: string | undefined | null) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

const TINTS = [
  'bg-sky-100 text-sky-900 dark:bg-sky-400/15 dark:text-sky-200',
  'bg-emerald-100 text-emerald-900 dark:bg-emerald-400/15 dark:text-emerald-200',
  'bg-amber-100 text-amber-900 dark:bg-amber-400/15 dark:text-amber-200',
  'bg-rose-100 text-rose-900 dark:bg-rose-400/15 dark:text-rose-200',
  'bg-teal-100 text-teal-900 dark:bg-teal-400/15 dark:text-teal-200',
  'bg-orange-100 text-orange-900 dark:bg-orange-400/15 dark:text-orange-200',
  'bg-slate-200 text-slate-900 dark:bg-slate-400/20 dark:text-slate-200',
  'bg-lime-100 text-lime-900 dark:bg-lime-400/15 dark:text-lime-200',
];

function tintOf(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return TINTS[hash % TINTS.length];
}

export function PersonAvatar({
  person,
  assistant,
  tinted,
  presence,
  className,
}: {
  person?: DirectoryPerson;
  assistant?: boolean;
  /** Gives each person their own muted colour, so initials are easier to tell apart in a conversation. */
  tinted?: boolean;
  /** Show whether the person is online. */
  presence?: boolean;
  className?: string;
}) {
  if (assistant) {
    return (
      <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary', className)}>
        <Sparkles className="h-4 w-4" aria-hidden />
      </span>
    );
  }
  const photo = (
    <Avatar className={cn('h-8 w-8 shrink-0 rounded-md', className)}>
      {person?.avatar_url ? <AvatarImage src={person.avatar_url} alt="" className="object-cover" /> : null}
      <AvatarFallback className={cn('rounded-[inherit] text-[11px] font-medium', tinted && person ? tintOf(person.user_id) : 'bg-muted text-muted-foreground')}>
        {initialsOf(person?.full_name)}
      </AvatarFallback>
    </Avatar>
  );
  if (!presence || !person || person.status === 'inactive') return photo;
  return (
    <span className="relative inline-flex shrink-0">
      {photo}
      <PresenceDot userId={person.user_id} className="absolute -bottom-1 -right-1" />
    </span>
  );
}
