import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { Download, Link2Off, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ItemIcon } from './components/bits';
import { formatSize } from './lib';
import { DriveError, driveBase, publicFetch } from './server';

/** Public page behind a share link. Works without signing in. */
export default function SharePage() {
  const { token = '' } = useParams();
  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ['drive', 'public-share', token],
    retry: false,
    queryFn: () => publicFetch<{ name: string; size: number; expiresAt: string | null }>(`/share/${encodeURIComponent(token)}`),
  });
  const gone = error instanceof DriveError && error.status === 404;

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm rounded-lg border border-border bg-card p-6 text-center">
        <img src="/favicon.png" alt="FLOW" className="mx-auto mb-6 h-8 w-8 rounded-md" />
        {isLoading ? (
          <Loader2 className="mx-auto h-6 w-6 animate-spin text-muted-foreground" aria-label="Loading" />
        ) : data ? (
          <>
            <ItemIcon kind="file" name={data.name} className="mx-auto h-10 w-10" />
            <h1 className="mt-3 break-words text-[15px] font-semibold">{data.name}</h1>
            <p className="mt-1 text-[13px] text-muted-foreground">{formatSize(data.size)}</p>
            <Button asChild className="mt-5 w-full gap-2">
              <a href={`${driveBase()}/api/drive/share/${encodeURIComponent(token)}/download`} rel="noreferrer">
                <Download className="h-4 w-4" /> Download
              </a>
            </Button>
            {data.expiresAt ? <p className="mt-3 text-[12px] text-muted-foreground">Available until {format(parseISO(data.expiresAt), 'd MMM yyyy, HH:mm')}</p> : null}
          </>
        ) : (
          <>
            <Link2Off className="mx-auto h-8 w-8 text-muted-foreground" aria-hidden />
            <h1 className="mt-3 text-[15px] font-semibold">{gone ? "This link doesn't work" : "The file couldn't be loaded"}</h1>
            <p className="mt-1 text-[13px] text-muted-foreground">
              {gone ? 'It may have expired or been turned off. Ask the person who sent it for a new one.' : error instanceof Error ? error.message : null}
            </p>
            {!gone ? (
              <Button variant="outline" size="sm" className="mt-4" onClick={() => void refetch()}>
                Try again
              </Button>
            ) : null}
          </>
        )}
      </div>
    </main>
  );
}
