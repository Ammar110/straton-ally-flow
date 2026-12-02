import { useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useUnlockDrive } from '../api';
import { errorText } from './dialogs';
import type { Drive } from '../types';

export function UnlockForm({ drive, compact = false }: { drive: Drive; compact?: boolean }) {
  const unlock = useUnlockDrive(drive.id);
  const [password, setPassword] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!password || unlock.isPending) return;
    unlock.mutate(password, {
      onSuccess: () => {
        setPassword('');
        toast.success(drive.password_scope === 'edit' ? 'Editing unlocked for 8 hours' : 'Drive unlocked for 8 hours');
      },
      onError: (error) => toast.error(errorText(error)),
    });
  };
  return (
    <form onSubmit={submit} className={compact ? 'flex min-w-0 flex-1 flex-wrap items-center gap-2' : 'mt-5 flex w-full max-w-sm flex-col gap-2 sm:flex-row'}>
      <Input
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        placeholder="Department drive password"
        aria-label="Department drive password"
        className={compact ? 'h-8 min-w-48 flex-1' : 'h-9 flex-1'}
      />
      <Button type="submit" size="sm" disabled={!password || unlock.isPending}>
        {unlock.isPending ? 'Unlocking…' : 'Unlock'}
      </Button>
    </form>
  );
}

export function LockedDrive({ drive, message }: { drive: Drive; message?: string }) {
  return (
    <div className="page flex min-h-[60vh] items-center justify-center">
      <section className="w-full max-w-lg rounded-xl border border-border bg-card p-7 text-center shadow-sm">
        <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-primary/10 text-primary">
          <KeyRound className="h-5 w-5" aria-hidden />
        </span>
        <h2 className="mt-4 text-lg font-semibold">{drive.name} is password protected</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {message ?? 'Enter the department password to open its files. Access stays unlocked for 8 hours on this account.'}
        </p>
        <div className="flex justify-center">
          <UnlockForm drive={drive} />
        </div>
      </section>
    </div>
  );
}

export function EditLockBanner({ drive }: { drive: Drive }) {
  if (!drive.locked || drive.password_scope !== 'edit') return null;
  return (
    <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-[13px]">
      <KeyRound className="h-4 w-4 shrink-0 text-primary" aria-hidden />
      <span className="shrink-0">Viewing is available. Enter the department password to edit:</span>
      <UnlockForm drive={drive} compact />
    </div>
  );
}

