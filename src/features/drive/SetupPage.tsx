import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Eye, EyeOff, History, Loader2, PlugZap, ShieldCheck, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, RowSkeleton } from './components/bits';
import { errorText } from './components/dialogs';
import { driveKeys, useDrives, useLegacyImport } from './api';
import { driveFetch } from './server';
import type { Drive } from './types';

type ProxyType = 'socks5' | 'mtproto';

interface Setup {
  mode: 'form' | 'env';
  connected: boolean;
  problem: string | null;
  premium?: boolean;
  savedMessages?: boolean;
  account?: string | null;
  hasFiles?: boolean;
  phone?: string | null;
  apiId?: number | null;
  proxy?: { type: ProxyType; host: string; port: number; user: string } | null;
  sharedKey?: boolean;
}

interface ProxyForm {
  on: boolean;
  type: ProxyType;
  host: string;
  port: string;
  user: string;
  password: string;
  secret: string;
}

type Step = { name: 'details' } | { name: 'code'; loginId: string; sentTo: string } | { name: 'password'; loginId: string };
type StepResult = { done?: boolean; needsPassword?: boolean; warning?: string | null };

const post = <T,>(path: string, json: unknown) => driveFetch<T>(`/setup${path}`, { method: 'POST', json });

const proxyFrom = (saved: Setup['proxy']): ProxyForm => ({
  on: Boolean(saved),
  type: saved?.type ?? 'socks5',
  host: saved?.host ?? '',
  port: saved ? String(saved.port) : '',
  user: saved?.user ?? '',
  password: '',
  secret: '',
});

const proxyBody = (p: ProxyForm) =>
  p.on
    ? p.type === 'socks5'
      ? { type: p.type, host: p.host, port: p.port, user: p.user, password: p.password }
      : { type: p.type, host: p.host, port: p.port, secret: p.secret }
    : null;

function Field({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-[12px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** A password box with a button to look at what was typed. */
function SecretInput({ id, value, onChange, placeholder, autoFocus, name }: { id: string; value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; name: string }) {
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return (
    <div className="relative">
      <Input
        id={id}
        type={shown ? 'text' : 'password'}
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        autoComplete="new-password"
        spellCheck={false}
        className="pr-9"
        onChange={(e) => onChange(e.target.value)}
      />
      <button
        type="button"
        aria-label={shown ? `Hide ${name}` : `Show ${name}`}
        onClick={() => setShown(!shown)}
        className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}

function ProxyFields({ proxy, onChange, saved }: { proxy: ProxyForm; onChange: (p: ProxyForm) => void; saved?: Setup['proxy'] }) {
  const set = (over: Partial<ProxyForm>) => onChange({ ...proxy, ...over });
  const savedHint = saved && saved.type === proxy.type && (saved.type === 'mtproto' || saved.user);
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Checkbox id="setup-proxy" checked={proxy.on} onCheckedChange={(v) => set({ on: v === true })} />
        <Label htmlFor="setup-proxy" className="cursor-pointer font-normal">
          Keep Telegram connected through a proxy
        </Label>
      </div>
      {proxy.on ? (
        <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
          <Tabs value={proxy.type} onValueChange={(v) => set({ type: v as ProxyType })}>
            <TabsList className="grid w-full grid-cols-2" aria-label="Proxy type">
              <TabsTrigger value="socks5" className="gap-1.5">
                <Zap className="h-3.5 w-3.5" aria-hidden /> SOCKS5
              </TabsTrigger>
              <TabsTrigger value="mtproto" className="gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden /> MTProto
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <Field id="setup-host" label="Proxy server">
            <Input id="setup-host" required value={proxy.host} placeholder="proxy.example.com" autoComplete="off" spellCheck={false} onChange={(e) => set({ host: e.target.value })} />
          </Field>
          <Field id="setup-port" label="Proxy port">
            <Input id="setup-port" required value={proxy.port} inputMode="numeric" pattern="[0-9]{1,5}" title="A number from 1 to 65535" placeholder={proxy.type === 'socks5' ? '1080' : '443'} autoComplete="off" onChange={(e) => set({ port: e.target.value })} />
          </Field>
          {proxy.type === 'socks5' ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id="setup-user" label="Username">
                <Input id="setup-user" value={proxy.user} placeholder="Optional" autoComplete="off" spellCheck={false} onChange={(e) => set({ user: e.target.value })} />
              </Field>
              <Field id="setup-proxy-password" label="Password">
                <SecretInput id="setup-proxy-password" name="proxy password" value={proxy.password} placeholder="Optional" onChange={(v) => set({ password: v })} />
              </Field>
            </div>
          ) : (
            <Field id="setup-secret" label="Secret">
              <SecretInput id="setup-secret" name="proxy secret" value={proxy.secret} placeholder="From the proxy's link" onChange={(v) => set({ secret: v })} />
            </Field>
          )}
          {savedHint ? <p className="text-[12px] text-muted-foreground">The saved {saved.type === 'mtproto' ? 'secret' : 'password'} isn't shown. Enter it again.</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function SignIn({ setup, onDone, onCancel }: { setup: Setup; onDone: (warning?: string | null) => Promise<void>; onCancel?: () => void }) {
  const [step, setStep] = useState<Step>({ name: 'details' });
  const [phone, setPhone] = useState('');
  const [apiId, setApiId] = useState(setup.apiId ? String(setup.apiId) : '');
  const [apiHash, setApiHash] = useState('');
  const [proxy, setProxy] = useState(() => proxyFrom(setup.proxy));
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alert = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (error) alert.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  const run = (work: () => Promise<void>) => async (e: FormEvent) => {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  };

  const after = async (result: StepResult, loginId: string) => {
    if (result.needsPassword) return setStep({ name: 'password', loginId });
    await onDone(result.warning);
  };

  const sendCode = run(async () => {
    const sent = await post<{ loginId: string; sentTo: string }>('/code', { phone, apiId, apiHash, proxy: proxyBody(proxy) });
    setCode('');
    setPassword('');
    setStep({ name: 'code', ...sent });
  });

  const back = () => {
    void post('/cancel', {}).catch(() => {});
    setError(null);
    setStep({ name: 'details' });
  };

  const problem = error ? (
    <p ref={alert} role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[13px] text-destructive">
      {error}
    </p>
  ) : null;
  const submit = (label: string, busy: string) => (
    <Button type="submit" className="w-full" disabled={pending}>
      {pending ? (
        <>
          <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> {busy}
        </>
      ) : (
        label
      )}
    </Button>
  );

  if (step.name === 'code') {
    const where = step.sentTo === 'app' ? 'your Telegram app' : step.sentTo === 'sms' ? `${phone} by SMS` : step.sentTo === 'email' ? 'your sign-in email' : phone;
    return (
      <form key="code" className="space-y-4" onSubmit={run(async () => after(await post<StepResult>('/sign-in', { loginId: step.loginId, code }), step.loginId))}>
        <Field id="setup-code" label="Code" hint={`Telegram sent a code to ${where}.`}>
          <Input id="setup-code" autoFocus required value={code} inputMode="numeric" autoComplete="one-time-code" onChange={(e) => setCode(e.target.value)} />
        </Field>
        {problem}
        {submit('Sign in', 'Signing in')}
        <Button type="button" variant="ghost" className="w-full" disabled={pending} onClick={back}>
          Back
        </Button>
      </form>
    );
  }

  if (step.name === 'password') {
    return (
      <form key="password" className="space-y-4" onSubmit={run(async () => after(await post<StepResult>('/password', { loginId: step.loginId, password }), step.loginId))}>
        <Field id="setup-password" label="Two-step verification password" hint="The password you set in Telegram. Flow doesn't keep it.">
          <SecretInput id="setup-password" name="password" autoFocus value={password} onChange={setPassword} />
        </Field>
        {problem}
        {submit('Sign in', 'Signing in')}
        <Button type="button" variant="ghost" className="w-full" disabled={pending} onClick={back}>
          Back
        </Button>
      </form>
    );
  }

  return (
    <form key="details" className="space-y-4" onSubmit={sendCode} autoComplete="off">
      <Field id="setup-phone" label="Phone number" hint={setup.phone ? `Signed in before as ${setup.phone}.` : undefined}>
        <Input id="setup-phone" type="tel" required value={phone} placeholder="+1234567890" autoComplete="off" onChange={(e) => setPhone(e.target.value)} />
      </Field>
      <Field id="setup-api-id" label="API ID">
        <Input id="setup-api-id" required value={apiId} inputMode="numeric" pattern="[0-9]+" title="A number" autoComplete="off" onChange={(e) => setApiId(e.target.value)} />
      </Field>
      <Field
        id="setup-api-hash"
        label="API hash"
        hint={
          <>
            Get the API ID and hash at{' '}
            <a href="https://my.telegram.org" target="_blank" rel="noreferrer" className="text-primary hover:underline">
              my.telegram.org
            </a>
            , or reuse the ones from your old drive.
          </>
        }
      >
        <SecretInput id="setup-api-hash" name="API hash" value={apiHash} onChange={setApiHash} />
      </Field>
      <ProxyFields proxy={proxy} onChange={setProxy} saved={setup.proxy} />
      {problem}
      {submit('Send code', 'Connecting to Telegram')}
      {onCancel ? (
        <Button type="button" variant="ghost" className="w-full" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      ) : null}
    </form>
  );
}

function ChangeProxy({ setup, onDone, onCancel }: { setup: Setup; onDone: () => Promise<void>; onCancel: () => void }) {
  const [proxy, setProxy] = useState(() => proxyFrom(setup.proxy));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      await post('/proxy', { proxy: proxyBody(proxy) });
      await onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  };
  return (
    <form className="space-y-4" onSubmit={submit}>
      <ProxyFields proxy={proxy} onChange={setProxy} saved={setup.proxy} />
      {error ? (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-[13px] text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? 'Connecting' : 'Save and reconnect'}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="mb-4 flex gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-[13px]">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Names({ title, names, total }: { title: string; names: string[]; total: number }) {
  if (total === 0) return null;
  return (
    <details className="rounded-md border border-border text-[12px]">
      <summary className="cursor-pointer px-3 py-2">{title}</summary>
      <ul className="max-h-48 space-y-0.5 overflow-y-auto border-t border-border px-3 py-2 text-muted-foreground">
        {names.map((name, i) => (
          <li key={i} className="break-words">
            {name}
          </li>
        ))}
        {total > names.length ? <li>and {total - names.length} more</li> : null}
      </ul>
    </details>
  );
}

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** Two steps on purpose: what was found is shown before anybody else can see it. */
export function LegacyImportCard({ drives }: { drives: Drive[] }) {
  const client = useQueryClient();
  const { status, scan, run } = useLegacyImport();
  const [database, setDatabase] = useState<File | null>(null);
  const [driveId, setDriveId] = useState(() => (drives.find((d) => d.is_company) ?? drives[0]).id);
  const [photos, setPhotos] = useState(false);
  const job = status.data;
  const state = job?.state ?? 'idle';
  const working = scan.isPending || run.isPending || state === 'scanning' || state === 'importing';
  const target = drives.find((d) => d.id === driveId) ?? drives[0];
  const problem = scan.error ?? run.error ?? status.error;
  const toImport = (job?.files ?? 0) + (photos ? job?.photos ?? 0 : 0);
  // With the old database there can be something to do for files Flow already has.
  const canImport = toImport > 0 || (job?.database === true && (job.folders ?? 0) + (job.notes ?? 0) + (job.alreadyImported ?? 0) > 0);

  useEffect(() => {
    if (state !== 'done') return;
    void client.invalidateQueries({ queryKey: driveKeys.drives() });
    void client.invalidateQueries({ queryKey: ['drive', 'contents'] });
    void client.invalidateQueries({ queryKey: ['drive', 'notes'] });
  }, [state, client]);

  const progress =
    state === 'scanning'
      ? `Looking through Saved Messages. ${count(job?.scanned ?? 0, 'file')} checked.`
      : state === 'importing'
        ? `Importing ${job?.done ?? 0} of ${job?.total ?? 0}.`
        : state === 'done'
          ? [
              (job?.added ?? 0) > 0 ? `Imported ${count(job?.added ?? 0, 'file')}.` : 'No new files were imported.',
              (job?.moved ?? 0) > 0 ? `${count(job?.moved ?? 0, 'file')} moved to the right folder.` : '',
              (job?.notes ?? 0) > 0 ? `${count(job?.notes ?? 0, 'note')} added.` : '',
              (job?.added ?? 0) > 0 ? 'Look in the folder "Old drive".' : '',
            ].join(' ')
          : null;

  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
          <History className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold">Files from the previous drive</h3>
          <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
            Finds the files the old TelegramDrive kept in this account's Saved Messages. Nothing is imported until you have seen what was found, and nothing is imported twice.
          </p>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="legacy-db">
          Old database <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Input id="legacy-db" type="file" accept=".db,.sqlite,.sqlite3,application/octet-stream" disabled={working} onChange={(e) => setDatabase(e.target.files?.[0] ?? null)} />
        <p className="text-[12px] text-muted-foreground">
          <code>telegram_drive.db</code> from the old server, in <code>/app/data</code>. With it, folders, notes and who uploaded a file are kept. Flow reads it once and doesn't keep it.
        </p>
      </div>

      {progress ? (
        <p role="status" className="flex items-center gap-2 rounded-md bg-muted/60 px-3 py-2 text-[12px] text-muted-foreground">
          {working ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden /> : null}
          {progress}
        </p>
      ) : null}

      {state === 'ready' && job ? (
        <div className="space-y-3">
          <p role="status" className="rounded-md bg-muted/60 px-3 py-2 text-[12px] text-muted-foreground">
            {(job.files ?? 0) + (job.photos ?? 0) > 0
              ? `Found ${count(job.files ?? 0, 'new file')}${(job.photos ?? 0) > 0 ? ` and ${count(job.photos ?? 0, 'photo')} that may be from the old drive` : ''}${job.database ? `, ${count(job.folders ?? 0, 'folder')} and ${count(job.notes ?? 0, 'note')}` : ''}.`
              : 'No new files of the old drive were found in this account.'}
            {(job.alreadyImported ?? 0) > 0 ? ` ${count(job.alreadyImported ?? 0, 'file')} already in Flow.` : ''}
            {(job.files ?? 0) + (job.photos ?? 0) + (job.alreadyImported ?? 0) === 0 ? ' Is this the Telegram account the old drive used?' : ''}
            {job.truncated ? ' Saved Messages is very large: only the newest part was checked.' : ''}
          </p>
          <Names title={`Show ${count(job.files ?? 0, 'file')}`} names={job.fileNames ?? []} total={job.files ?? 0} />
          {(job.photos ?? 0) > 0 ? (
            <>
              <Names title={`Show ${count(job.photos ?? 0, 'photo')}`} names={job.photoNames ?? []} total={job.photos ?? 0} />
              <div className="flex items-start gap-2">
                <Checkbox id="legacy-photos" checked={photos} disabled={working} onCheckedChange={(v) => setPhotos(v === true)} className="mt-0.5" />
                <Label htmlFor="legacy-photos" className="cursor-pointer text-[12px] font-normal leading-relaxed">
                  Import these photos too. Without the old database they are only recognized by their caption, so check that none of them is private.
                </Label>
              </div>
            </>
          ) : null}
          <Names title={`${count(job.problemCount ?? 0, 'item')} can't be imported, or need attention`} names={job.problems ?? []} total={job.problemCount ?? 0} />
          {canImport ? (
            <div className="space-y-1.5">
              <Label htmlFor="legacy-target">Import into</Label>
              <Select value={target.id} onValueChange={setDriveId} disabled={working}>
                <SelectTrigger id="legacy-target" className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {drives.map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {d.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[12px] text-muted-foreground">
                {target.default_role !== 'none' ? 'Every employee can see the files there.' : 'Only people with access to that drive can see the files.'}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}

      {state === 'error' || problem ? (
        <p role="alert" className="text-[12px] text-destructive">
          {problem ? errorText(problem) : job?.error}
        </p>
      ) : null}

      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="outline" disabled={working} onClick={() => scan.mutate(database)}>
          {state === 'ready' || state === 'done' ? 'Look again' : 'Find old files'}
        </Button>
        {state === 'ready' && canImport ? (
          <Button size="sm" disabled={working} onClick={() => run.mutate({ driveId: target.id, photos })}>
            {toImport > 0 ? `Import ${count(toImport, 'file')}` : 'Apply folders and notes'}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

/** Where an admin connects the Telegram account that stores every file in Flow. */
export default function SetupPage() {
  const client = useQueryClient();
  const { data: drives = [] } = useDrives();
  const { data: setup, isLoading, error, refetch } = useQuery({
    queryKey: ['drive', 'setup'],
    queryFn: () => driveFetch<Setup>('/setup'),
    retry: false,
    // Filling in the form must not be interrupted by a refresh.
    refetchOnWindowFocus: false,
  });
  const [editing, setEditing] = useState<'sign-in' | 'proxy' | null>(null);

  const [warning, setWarning] = useState<string | null>(null);

  const done = async (problem?: string | null) => {
    const { data } = await refetch();
    void client.invalidateQueries({ queryKey: driveKeys.status() });
    setEditing(null);
    setWarning(problem ?? null);
    if (data?.connected && !problem) toast.success('Telegram is connected. Files are stored there now.');
  };

  const body = () => {
    if (isLoading) return <RowSkeleton />;
    if (!setup) {
      return (
        <EmptyState icon={PlugZap} title="The storage connection can't be shown" action={<Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button>}>
          {errorText(error)}
        </EmptyState>
      );
    }
    const card = 'rounded-lg border border-border bg-card p-4';
    if (setup.mode === 'env') {
      return (
        <div className={card}>
          <p className="text-[14px] font-semibold">{setup.connected ? 'Connected' : 'Not connected'}</p>
          <p className="mt-1 text-[13px] text-muted-foreground">This server's connection is set with environment variables. Remove TELEGRAM_SESSION there to use this form instead.</p>
          {setup.problem ? <p className="mt-2 text-[13px] text-destructive">{setup.problem}</p> : null}
        </div>
      );
    }
    const showForm = editing === 'sign-in' || !setup.account;
    return (
      <>
        {setup.sharedKey ? (
          <Notice>
            This server uses a legacy Supabase key. Create a secret key (<code>sb_secret_…</code>) in Supabase and set it as <code>SUPABASE_SERVICE_ROLE_KEY</code> before you connect. Anyone who has the legacy
            key could otherwise read this Telegram login, and after replacing it later you would have to sign in again.
          </Notice>
        ) : null}
        {setup.account ? (
          <div className={`${card} mb-4`}>
            <div className="flex items-center gap-2">
              {setup.connected ? <CheckCircle2 className="h-4 w-4 text-success" aria-hidden /> : <AlertTriangle className="h-4 w-4 text-warning" aria-hidden />}
              <p className="text-[14px] font-semibold">{setup.connected ? 'Connected to Telegram' : 'Not connected'}</p>
            </div>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
              <dt className="text-muted-foreground">Account</dt>
              <dd className="truncate">
                {setup.account}
                {setup.phone ? ` (${setup.phone})` : ''}
                {setup.premium ? ', Premium' : ''}
              </dd>
              {setup.connected ? (
                <>
                  <dt className="text-muted-foreground">Files</dt>
                  <dd>{setup.savedMessages ? 'Saved Messages' : 'Private channel'}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">Proxy</dt>
              <dd className="truncate">{setup.proxy ? `${setup.proxy.type === 'socks5' ? 'SOCKS5' : 'MTProto'} ${setup.proxy.host}:${setup.proxy.port}` : 'None'}</dd>
            </dl>
            {setup.connected && setup.savedMessages ? (
              <p className="mt-3 text-[12px] text-muted-foreground">
                Telegram didn't let this account create a channel, so files are kept in its Saved Messages. Don't delete the .bin files there: they are the files people uploaded.
              </p>
            ) : null}
            {setup.problem || warning ? (
              <p role="alert" className="mt-3 text-[13px] text-destructive">
                {setup.problem ?? warning}
              </p>
            ) : null}
            {editing === null ? (
              <div className="mt-4 flex flex-wrap gap-2">
                {setup.phone ? (
                  <Button size="sm" variant="outline" onClick={() => setEditing('proxy')}>
                    Change proxy
                  </Button>
                ) : null}
                <Button size="sm" variant="outline" onClick={() => setEditing('sign-in')}>
                  Sign in again
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void refetch()}>
                  Check again
                </Button>
              </div>
            ) : null}
            {editing === 'proxy' ? (
              <div className="mt-4 border-t border-border pt-4">
                <ChangeProxy setup={setup} onDone={done} onCancel={() => setEditing(null)} />
              </div>
            ) : null}
          </div>
        ) : null}
        {showForm ? (
          <div className={card}>
            {setup.account && setup.hasFiles ? <p className="mb-4 text-[13px] text-muted-foreground">Use the same Telegram account: it holds the files.</p> : null}
            <SignIn setup={setup} onDone={done} onCancel={setup.account ? () => setEditing(null) : undefined} />
          </div>
        ) : null}
      </>
    );
  };

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h2 className="page-title">Storage connection</h2>
          <p className="page-subtitle">The Telegram account that stores every file uploaded in Flow.</p>
        </div>
      </div>
      <div className="max-w-md space-y-4">
        {body()}
        {setup?.connected && drives.length > 0 ? <LegacyImportCard drives={drives} /> : null}
      </div>
    </div>
  );
}
