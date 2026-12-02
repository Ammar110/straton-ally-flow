import { useEffect, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { BarChart3, Check, Clock3 } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { usePoll, useVotePoll } from '../polls';

export function PollCard({ pollId, channelId, readOnly = false }: { pollId: string; channelId: string; readOnly?: boolean }) {
  const { data, isLoading, isError } = usePoll(pollId, channelId);
  const vote = useVotePoll(pollId, channelId);
  const [, setClock] = useState(0);
  useEffect(() => {
    if (!data?.poll.closes_at) return;
    const remaining = Date.parse(data.poll.closes_at) - Date.now();
    if (remaining <= 0) return;
    const timer = window.setTimeout(() => setClock((n) => n + 1), Math.min(remaining + 50, 2 ** 31 - 1));
    return () => window.clearTimeout(timer);
  }, [data?.poll.closes_at]);
  if (isLoading) return <div className="mt-2 h-28 max-w-lg animate-pulse rounded-xl border bg-muted/30" aria-label="Loading poll" />;
  if (isError || !data) return <p className="mt-2 text-xs text-muted-foreground">Poll unavailable.</p>;
  const { poll, options, results } = data;
  const totalVoters = results[0]?.total_voters ?? 0;
  const closed = Boolean(poll.closes_at && Date.parse(poll.closes_at) <= Date.now());
  return <section aria-label={`Poll: ${poll.question}`} className="mt-2 max-w-lg overflow-hidden rounded-xl border bg-card shadow-sm">
    <div className="border-b bg-muted/30 px-4 py-3"><div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-primary"><BarChart3 className="h-3.5 w-3.5" /> Poll</div><h4 className="mt-1 break-words text-sm font-semibold">{poll.question}</h4><p className="mt-1 text-xs text-muted-foreground">{poll.multiple_choice ? 'Select multiple options' : 'Select one option'}</p></div>
    <div className="space-y-2 p-3">{options.map((option) => {
      const result = results.find((row) => row.option_id === option.id);
      const count = result?.vote_count ?? 0;
      const percent = totalVoters > 0 ? Math.round(count / totalVoters * 100) : 0;
      const mine = Boolean(result?.selected);
      return <button key={option.id} type="button" disabled={closed || readOnly || vote.isPending} aria-pressed={mine} onClick={() => vote.mutate(option.id, { onError: (error) => toast.error(error.message) })} className={cn('relative flex w-full items-center gap-2 overflow-hidden rounded-lg border px-3 py-2.5 text-left text-sm transition-colors hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default', mine && 'border-primary/60')}>
        <span className="absolute inset-y-0 left-0 bg-primary/10 transition-[width]" style={{ width: `${percent}%` }} aria-hidden /><span className={cn('relative flex h-4 w-4 shrink-0 items-center justify-center border border-muted-foreground/50', poll.multiple_choice ? 'rounded' : 'rounded-full', mine && 'border-primary bg-primary text-primary-foreground')}>{mine ? <Check className="h-3 w-3" /> : null}</span><span className="relative min-w-0 flex-1 break-words">{option.label}</span><span className="relative shrink-0 tabular-nums text-xs text-muted-foreground">{percent}%</span>
      </button>;
    })}</div>
    <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2 text-xs text-muted-foreground"><span>{totalVoters} {totalVoters === 1 ? 'vote' : 'votes'}</span><span className="flex items-center gap-1"><Clock3 className="h-3.5 w-3.5" />{closed ? 'Closed' : poll.closes_at ? `Closes ${format(parseISO(poll.closes_at), 'd MMM, h:mm a')}` : 'Open'}</span></div>
  </section>;
}
