import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export interface ConfirmOptions {
  title: string;
  description?: string;
  /** Defaults to "Confirm". */
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button, for deleting or leaving. */
  destructive?: boolean;
}

type Pending = ConfirmOptions & { resolve: (value: boolean) => void };

let pending: Pending | null = null;
const listeners = new Set<(value: Pending | null) => void>();

function publish(value: Pending | null) {
  pending = value;
  for (const listener of listeners) listener(value);
}

/**
 * Ask for confirmation in the app's own dialog instead of the browser's.
 * `if (await confirmDialog({ title: 'Delete this?' })) …`
 */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    // A second question replaces the first, which is answered "no".
    pending?.resolve(false);
    publish({ ...options, resolve });
  });
}

/** Mounted once by the app shell: renders whichever question is open. */
export function ConfirmDialogHost() {
  const [question, setQuestion] = useState<Pending | null>(pending);

  useEffect(() => {
    listeners.add(setQuestion);
    setQuestion(pending);
    return () => {
      listeners.delete(setQuestion);
    };
  }, []);

  const answer = (value: boolean) => {
    const current = question;
    publish(null);
    current?.resolve(value);
  };

  return (
    <Dialog open={Boolean(question)} onOpenChange={(open) => { if (!open) answer(false); }}>
      <DialogContent className="sm:max-w-[420px]" showClose={false}>
        <DialogHeader>
          <DialogTitle className="flex items-start gap-2.5">
            {question?.destructive ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden /> : null}
            <span className="min-w-0">{question?.title}</span>
          </DialogTitle>
          {question?.description ? <DialogDescription>{question.description}</DialogDescription> : null}
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={() => answer(false)}>
            {question?.cancelLabel ?? 'Cancel'}
          </Button>
          <Button
            variant={question?.destructive ? 'destructive' : 'default'}
            autoFocus
            onClick={() => answer(true)}
          >
            {question?.confirmLabel ?? 'Confirm'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
