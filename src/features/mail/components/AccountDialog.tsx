import { useState, type FormEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { useAddAccount, useProviders, useRelogin, type AccountSetup } from '../api';
import type { MailAccount, Provider, ProviderId, Security, ServerSettings } from '../types';

const SECURITY_LABEL: Record<Security, string> = { tls: 'SSL/TLS', starttls: 'STARTTLS', none: 'None' };
const DEFAULT_PORTS = { imap: { tls: 993, starttls: 143, none: 143 }, smtp: { tls: 465, starttls: 587, none: 25 } } as const;

const serverLine = (p: Provider) => (p.imap ? `${p.imap.host} · ${SECURITY_LABEL[p.imap.security]}` : 'Any IMAP and SMTP server');

/**
 * Connects a mailbox, or signs in to one again. Flow's server tests the login
 * before anything is saved, and keeps the password; the browser never gets it back.
 */
export function AccountDialog({ account, onClose, onAdded }: { account?: MailAccount; onClose: () => void; onAdded?: (account: MailAccount) => void }) {
  const providers = useProviders();
  const [providerId, setProviderId] = useState<ProviderId | null>(account?.provider ?? null);
  const provider = providers.data?.find((p) => p.id === providerId) ?? null;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        {!provider ? (
          <>
            <DialogHeader>
              <DialogTitle className="text-[15px]">Add a mailbox</DialogTitle>
              <DialogDescription className="text-[13px]">Choose where your email is hosted.</DialogDescription>
            </DialogHeader>
            {providers.isError ? (
              <p role="alert" className="text-[13px] text-destructive">{(providers.error as Error).message}</p>
            ) : (
              <ul className="-mx-2 space-y-1" aria-busy={providers.isLoading}>
                {(providers.data ?? []).map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => setProviderId(p.id)}
                      className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background text-[13px] font-medium">{p.name[0]}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px] font-medium">{p.name}</span>
                        <span className="block truncate text-[12px] text-muted-foreground">{serverLine(p)}</span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <AccountForm
            provider={provider}
            account={account}
            onBack={account ? undefined : () => setProviderId(null)}
            onClose={onClose}
            onAdded={onAdded}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-[13px]">{label}</Label>
      {children}
      {hint ? <p className="text-[12px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function ServerFields({ kind, value, onChange }: { kind: 'imap' | 'smtp'; value: ServerSettings; onChange: (next: ServerSettings) => void }) {
  const title = kind === 'imap' ? 'Incoming mail (IMAP)' : 'Outgoing mail (SMTP)';
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1.5 text-[13px] font-medium">{title}</legend>
      <div className="grid grid-cols-[1fr_88px] gap-2">
        <Input aria-label={`${title} server`} placeholder={kind === 'imap' ? 'imap.example.com' : 'smtp.example.com'} value={value.host} onChange={(e) => onChange({ ...value, host: e.target.value.trim() })} autoCapitalize="off" spellCheck={false} required />
        <Input aria-label={`${title} port`} inputMode="numeric" value={String(value.port)} onChange={(e) => onChange({ ...value, port: Number(e.target.value.replace(/\D/g, '')) || 0 })} required />
      </div>
      <div className="inline-flex rounded-md border border-border p-0.5" role="radiogroup" aria-label={`${title} security`}>
        {(['tls', 'starttls'] as const).map((security) => (
          <button
            key={security}
            type="button"
            role="radio"
            aria-checked={value.security === security}
            onClick={() => onChange({ ...value, security, port: DEFAULT_PORTS[kind][security] })}
            className={cn('h-7 rounded px-2.5 text-[12px] transition-colors', value.security === security ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')}
          >
            {SECURITY_LABEL[security]}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function AccountForm({ provider, account, onBack, onClose, onAdded }: {
  provider: Provider;
  account?: MailAccount;
  onBack?: () => void;
  onClose: () => void;
  onAdded?: (account: MailAccount) => void;
}) {
  const add = useAddAccount();
  const relogin = useRelogin();
  const [email, setEmail] = useState(account?.email ?? '');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState(account?.display_name ?? '');
  const [label, setLabel] = useState('');
  const [username, setUsername] = useState(account && account.username !== account.email ? account.username : '');
  const [advanced, setAdvanced] = useState(Boolean(username));
  const [godaddyKind, setGodaddyKind] = useState<'professional' | 'm365'>('professional');
  const [imap, setImap] = useState<ServerSettings>(account
    ? { host: account.imap_host, port: account.imap_port, security: account.imap_security }
    : { host: '', port: 993, security: 'tls' });
  const [smtp, setSmtp] = useState<ServerSettings>(account
    ? { host: account.smtp_host, port: account.smtp_port, security: account.smtp_security }
    : { host: '', port: 465, security: 'tls' });
  const [error, setError] = useState('');
  const busy = add.isPending || relogin.isPending;
  const other = provider.id === 'other';
  const blocked = provider.id === 'godaddy' && godaddyKind === 'm365';

  // For Other, guess mail.<domain>-style names once the address is typed.
  const guessServers = () => {
    const domain = email.split('@')[1]?.toLowerCase();
    if (!other || !domain) return;
    if (!imap.host) setImap((s) => ({ ...s, host: `imap.${domain}` }));
    if (!smtp.host) setSmtp((s) => ({ ...s, host: `smtp.${domain}` }));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (blocked) return;
    setError('');
    const setup: AccountSetup = {
      provider: provider.id,
      email: email.trim(),
      password,
      username: username.trim() || undefined,
      display_name: displayName.trim(),
      label: label.trim() || undefined,
      ...(other ? { imap, smtp } : {}),
    };
    try {
      if (account) {
        await relogin.mutateAsync({ id: account.id, password, username: setup.username, imap: setup.imap, smtp: setup.smtp });
        onClose();
      } else {
        const saved = await add.mutateAsync(setup);
        onAdded?.(saved);
        onClose();
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const gmail = provider.id === 'gmail';

  return (
    <form onSubmit={submit} className="space-y-4" noValidate={false}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-1 text-[15px]">
          {onBack ? (
            <button type="button" onClick={onBack} aria-label="Choose another provider" className="-ml-1 flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
              <ChevronLeft className="h-4 w-4" />
            </button>
          ) : null}
          {account ? `Sign in to ${account.email}` : provider.name}
        </DialogTitle>
        <DialogDescription className="text-[13px]">
          {account ? 'Enter the password again. Flow checks it before saving.' : 'Flow checks the sign-in before saving. Your password stays on Flow’s server, encrypted.'}
        </DialogDescription>
      </DialogHeader>

      {provider.id === 'godaddy' && !account ? (
        <div className="space-y-1.5">
          <div className="inline-flex rounded-md border border-border p-0.5" role="radiogroup" aria-label="GoDaddy email product">
            {([['professional', 'Professional Email'], ['m365', 'Microsoft 365']] as const).map(([kind, text]) => (
              <button key={kind} type="button" role="radio" aria-checked={godaddyKind === kind} onClick={() => setGodaddyKind(kind)}
                className={cn('h-7 rounded px-2.5 text-[12px] transition-colors', godaddyKind === kind ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                {text}
              </button>
            ))}
          </div>
          {blocked ? (
            <p className="text-[12px] text-muted-foreground">
              Microsoft 365 mailboxes only accept a Microsoft sign-in, not a password, so they can't be added here yet. Professional Email works with your mailbox password.
            </p>
          ) : null}
        </div>
      ) : null}

      {!blocked ? (
        <>
          <Field id="mail-email" label="Email address">
            <Input id="mail-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} onBlur={guessServers} placeholder="you@yourcompany.com" required readOnly={Boolean(account)} autoFocus={!account} />
          </Field>
          <Field
            id="mail-password"
            label={provider.passwordLabel}
            hint={gmail ? (
              <>
                Not your Google password. Turn on 2-Step Verification, then{' '}
                <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-primary underline-offset-2 hover:underline">
                  create an app password<ExternalLink className="h-3 w-3" aria-hidden />
                </a>
                .
              </>
            ) : provider.id === 'hostinger' ? 'The mailbox password from hPanel, Emails.' : undefined}
          >
            <Input id="mail-password" type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus={Boolean(account)} />
          </Field>

          {!account ? (
            <>
              <Field id="mail-name" label="Your name" hint="Shown to the people you write to">
                <Input id="mail-name" autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={120} />
              </Field>
              <Field id="mail-label" label="Name in Flow" hint="Optional, for telling mailboxes apart">
                <Input id="mail-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={email || 'Work'} maxLength={60} />
              </Field>
            </>
          ) : null}

          {other ? (
            <div className="space-y-4 rounded-md border border-border p-3">
              <ServerFields kind="imap" value={imap} onChange={setImap} />
              <ServerFields kind="smtp" value={smtp} onChange={setSmtp} />
            </div>
          ) : null}

          {advanced || other ? (
            <Field id="mail-user" label="User name" hint="Only if your provider signs in with something other than the email address">
              <Input id="mail-user" value={username} onChange={(e) => setUsername(e.target.value)} placeholder={email} autoCapitalize="off" spellCheck={false} />
            </Field>
          ) : (
            <button type="button" onClick={() => setAdvanced(true)} className="text-[12px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
              Use a different user name
            </button>
          )}
        </>
      ) : null}

      {error ? <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-[13px] text-destructive">{error}</p> : null}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || blocked || !email || !password}>
          {busy ? 'Checking…' : account ? 'Sign in' : 'Connect'}
        </Button>
      </div>
    </form>
  );
}
