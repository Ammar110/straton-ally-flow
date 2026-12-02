import { cn } from '@/lib/utils';

/**
 * What somebody is doing in a conversation, as a small moving picture:
 * hopping dots while typing, a voice that rises and falls while recording
 * audio, a camera lens that turns while recording video.
 */
export function ActivityIcon({ kind, label, className }: { kind: 'typing' | 'audio' | 'video'; label?: string; className?: string }) {
  const a11y = label ? { role: 'img' as const, 'aria-label': label, title: label } : { 'aria-hidden': true as const };
  if (kind === 'audio') {
    return (
      <span {...a11y} className={cn('flow-voice inline-flex h-3.5 shrink-0 items-center gap-[2px]', className)}>
        {[0, 1, 2, 3, 4].map((i) => <span key={i} />)}
      </span>
    );
  }
  if (kind === 'video') {
    return (
      <span {...a11y} className={cn('flow-lens relative inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center', className)}>
        <span className="flow-lens-ring absolute inset-0 rounded-full" />
        <span className="flow-rec-dot relative h-1.5 w-1.5 rounded-full bg-rose-500" />
      </span>
    );
  }
  return (
    <span {...a11y} className={cn('flow-typing inline-flex h-3.5 shrink-0 items-center gap-[3px]', className)}>
      {[0, 1, 2].map((i) => <span key={i} />)}
    </span>
  );
}
