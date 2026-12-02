import { useEffect, useState, type FormEvent } from 'react';
import { Ban, Download, FolderInput, Play, Plus, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { useAccounts } from '../api';
import {
  useBlocked, useCancelScheduled, useCategories, useContacts, useDeleteCategory, useDeleteContact, useDeleteGroup,
  useDeleteRule, useDeleteSignature, useDeleteTemplate, useImportContacts, useRules, useRunRules, useSaveCategory,
  useSaveContact, useSaveGroup, useSaveRule, useSaveSignature, useSaveTemplate, useScheduled, useSignatures,
  useTemplates, useUnblockSender, type ContactInput, type RuleInputDraft, type SignatureInput,
  type TemplateInput,
} from '../prefs-api';
import { openSettings, closeSettings, useMailUi, type SettingsTab } from '../ui-store';
import type { CategoryColor, MailCategory, MailContact, MailContactGroup, MailRule } from '../types';
import { categoryDot } from '../format';
import { RichEditor } from './RichEditor';

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'signatures', label: 'Signatures' },
  { id: 'templates', label: 'Templates' },
  { id: 'categories', label: 'Categories' },
  { id: 'contacts', label: 'Contacts' },
  { id: 'rules', label: 'Rules' },
  { id: 'later', label: 'Later' },
];

const COLORS: CategoryColor[] = ['slate', 'red', 'amber', 'green', 'blue', 'indigo', 'violet', 'rose', 'teal'];

const rowClass = 'flex items-center gap-2 rounded-md border border-border px-3 py-2 text-[13px]';
const hint = 'text-[12px] text-muted-foreground';
const iconButton = 'flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-destructive';

/** Settings that belong to Mail: the panels behind the sidebar's gear. */
export function MailSettings() {
  const ui = useMailUi();
  if (!ui.settings) return null;
  return <MailSettingsDialog tab={ui.settings} />;
}

function MailSettingsDialog({ tab }: { tab: SettingsTab }) {
  const [value, setValue] = useState<SettingsTab>(tab);
  useEffect(() => setValue(tab), [tab]);
  const change = (next: string) => {
    setValue(next as SettingsTab);
    openSettings(next as SettingsTab);
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) closeSettings(); }}>
      <DialogContent className="flex h-[min(680px,calc(100dvh-3rem))] max-w-none flex-col gap-0 p-0 sm:max-w-3xl">
        <DialogHeader className="shrink-0 border-b border-border px-5 py-3">
          <DialogTitle className="text-[15px]">Mail settings</DialogTitle>
          <DialogDescription className="text-[12px]">
            Signatures, templates, labels, contacts and rules are yours alone.
          </DialogDescription>
        </DialogHeader>
        <Tabs value={value} onValueChange={change} className="flex min-h-0 flex-1 flex-col">
          <TabsList className="mx-4 mt-3 h-8 shrink-0 justify-start gap-0.5 bg-muted p-0.5">
            {TABS.map((entry) => (
              <TabsTrigger key={entry.id} value={entry.id} className="h-7 px-2.5 text-[12px]">{entry.label}</TabsTrigger>
            ))}
          </TabsList>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            <TabsContent value="signatures" className="mt-0"><SignaturesTab /></TabsContent>
            <TabsContent value="templates" className="mt-0"><TemplatesTab /></TabsContent>
            <TabsContent value="categories" className="mt-0"><CategoriesTab /></TabsContent>
            <TabsContent value="contacts" className="mt-0"><ContactsTab /></TabsContent>
            <TabsContent value="rules" className="mt-0"><RulesTab /></TabsContent>
            <TabsContent value="later" className="mt-0"><LaterTab /></TabsContent>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

// ---- Signatures ----

function SignaturesTab() {
  const signatures = useSignatures();
  const save = useSaveSignature();
  const remove = useDeleteSignature();
  const [editing, setEditing] = useState<SignatureInput | null>(null);
  const [error, setError] = useState('');

  if (editing) {
    const submit = async () => {
      setError('');
      try {
        await save.mutateAsync(editing);
        setEditing(null);
        toast('Signature saved');
      } catch (e) {
        setError((e as Error).message);
      }
    };
    return (
      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="signature-name" className="text-[13px]">Name</Label>
          <Input id="signature-name" value={editing.name} onChange={(event) => setEditing({ ...editing, name: event.target.value })} maxLength={60} autoFocus />
          <p className={hint}>Shown when you insert it, never sent.</p>
        </div>
        <div className="overflow-hidden rounded-md border border-border">
          <RichEditor
            initialHtml={editing.html}
            onChange={(html) => setEditing((current) => (current ? { ...current, html } : current))}
            ariaLabel="Signature"
          />
        </div>
        <div className="space-y-1.5">
          {[
            ['is_default', 'Use by itself'],
            ['auto_new', 'Add to new messages'],
            ['auto_reply', 'Add to replies and forwards'],
            ['auto_forward', 'Add to forwards'],
          ].map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-[13px]">
              <Checkbox
                checked={editing[key as keyof SignatureInput] === true}
                onCheckedChange={(checked) => setEditing({ ...editing, [key]: checked === true })}
              />
              {label}
            </label>
          ))}
        </div>
        {error ? <p role="alert" className="text-[12px] text-destructive">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>Cancel</Button>
          <Button type="button" size="sm" onClick={() => void submit()} disabled={save.isPending}>Save</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <p className={hint}>A signature is added to the messages you choose, or by itself.</p>
        <Button size="sm" onClick={() => setEditing({ name: '', html: '', is_default: false, auto_new: true, auto_reply: true, auto_forward: false })}>
          <Plus className="mr-1.5 h-3.5 w-3.5" />New signature
        </Button>
      </div>
      {(signatures.data?.length ?? 0) === 0 ? <p className={hint}>No signatures yet.</p> : null}
      {(signatures.data ?? []).map((signature) => (
        <div key={signature.id} className={rowClass}>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{signature.name}</p>
            <p className="truncate text-[11px] text-muted-foreground">
              {signature.is_default ? 'Default' : 'Not the default'}
              {signature.auto_new ? ' · new messages' : ''}
              {signature.auto_reply ? ' · replies' : ''}
            </p>
          </div>
          <Button size="sm" variant="ghost" className="h-7 px-2 text-[12px]" onClick={() => setEditing({
            id: signature.id, name: signature.name, html: signature.html, is_default: signature.is_default,
            auto_new: signature.auto_new, auto_reply: signature.auto_reply, auto_forward: signature.auto_forward,
          })}>Edit</Button>
          <button type="button" aria-label={`Delete ${signature.name}`} onClick={() => remove.mutate(signature.id, {
            onError: (e) => toast.error((e as Error).message),
          })} className={iconButton}><Trash2 className="h-3.5 w-3.5" /></button>
        </div>
      ))}
    </div>
  );
}

// ---- Templates ----

function TemplatesTab() {
  const templates = useTemplates();
  const save = useSaveTemplate();
  const remove = useDeleteTemplate();
  const [editing, setEditing] = useState<TemplateInput | null>(null);
  const [error, setError] = useState('');

  if (editing) {
    const submit = async () => {
      setError('');
      try {
        await save.mutateAsync(editing);
        setEditing(null);
        toast('Template saved');
      } catch (e) {
        setError((e as Error).message);
      }
    };
    return (
      <div className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="template-name" className="text-[13px]">Template name</Label>
            <Input id="template-name" value={editing.name} onChange={(event) => setEditing({ ...editing, name: event.target.value })} maxLength={80} autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="template-subject" className="text-[13px]">Subject</Label>
            <Input id="template-subject" value={editing.subject} onChange={(event) => setEditing({ ...editing, subject: event.target.value })} maxLength={900} />
          </div>
        </div>
        <div className="overflow-hidden rounded-md border border-border">
          <RichEditor initialHtml={editing.html} onChange={(html) => setEditing((current) => (current ? { ...current, html } : current))} ariaLabel="Template" />
        </div>
        {error ? <p role="alert" className="text-[12px] text-destructive">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>Cancel</Button>
          <Button type="button" size="sm" onClick={() => void submit()} disabled={save.isPending}>Save</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <p className={hint}>Reusable messages: quotes, follow-ups, meeting notes.</p>
        <Button size="sm" onClick={() => setEditing({ name: '', subject: '', html: '' })}>
          <Plus className="mr-1.5 h-3.5 w-3.5" />New template
        </Button>
      </div>
      {(templates.data?.length ?? 0) === 0 ? <p className={hint}>No templates yet. You can also save one from the composer.</p> : null}
      {(templates.data ?? []).map((template) => (
        <div key={template.id} className={rowClass}>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{template.name}</p>
            <p className="truncate text-[11px] text-muted-foreground">{template.subject || 'No subject'}</p>
          </div>
          <Button size="sm" variant="ghost" className="h-7 px-2 text-[12px]" onClick={() => setEditing({
            id: template.id, name: template.name, subject: template.subject, html: template.html,
          })}>Edit</Button>
          <button type="button" aria-label={`Delete ${template.name}`} onClick={() => remove.mutate(template.id, {
            onError: (e) => toast.error((e as Error).message),
          })} className={iconButton}><Trash2 className="h-3.5 w-3.5" /></button>
        </div>
      ))}
    </div>
  );
}

// ---- Categories ----

function CategoriesTab() {
  const categories = useCategories();
  const save = useSaveCategory();
  const remove = useDeleteCategory();
  const [name, setName] = useState('');
  const [color, setColor] = useState<CategoryColor>('slate');
  const [error, setError] = useState('');

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setError('');
    try {
      await save.mutateAsync({ name: name.trim(), color });
      setName('');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="space-y-3">
      <p className={hint}>Coloured labels for messages: “Client”, “Invoices”, “Follow up”.</p>
      <form onSubmit={add} className="flex flex-wrap items-end gap-2">
        <div className="min-w-[160px] flex-1 space-y-1.5">
          <Label htmlFor="category-name" className="text-[13px]">Name</Label>
          <Input id="category-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={40} placeholder="Client" />
        </div>
        <div className="w-28 space-y-1.5">
          <Label className="text-[13px]">Colour</Label>
          <Select value={color} onValueChange={(value) => setColor(value as CategoryColor)}>
            <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
            <SelectContent>
              {COLORS.map((entry) => (
                <SelectItem key={entry} value={entry}>
                  <span className="flex items-center gap-2"><span className={cn('h-2.5 w-2.5 rounded-full', categoryDot(entry))} aria-hidden />{entry}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button type="submit" size="sm" disabled={save.isPending || !name.trim()}><Plus className="mr-1.5 h-3.5 w-3.5" />Add</Button>
      </form>
      {error ? <p role="alert" className="text-[12px] text-destructive">{error}</p> : null}
      {(categories.data?.length ?? 0) === 0 ? <p className={hint}>No categories yet.</p> : null}
      {(categories.data ?? []).map((category: MailCategory) => (
        <div key={category.id} className={rowClass}>
          <span className={cn('h-2.5 w-2.5 rounded-full', categoryDot(category.color))} aria-hidden />
          <span className="min-w-0 flex-1 truncate">{category.name}</span>
          <button type="button" aria-label={`Delete ${category.name}`} onClick={() => remove.mutate(category.id, {
            onError: (e) => toast.error((e as Error).message),
          })} className={iconButton}><Trash2 className="h-3.5 w-3.5" /></button>
        </div>
      ))}
    </div>
  );
}

// ---- Contacts and groups ----

const CSV_HEADER = 'name,email,company,title,phone';
const csvCell = (value: string) => `"${String(value ?? '').replace(/"/g, '""')}"`;

function ContactsTab() {
  const [query, setQuery] = useState('');
  const contactsQuery = useContacts(query);
  const contacts = contactsQuery.data?.contacts ?? [];
  const groups = contactsQuery.data?.groups ?? [];
  const save = useSaveContact();
  const remove = useDeleteContact();
  const importMany = useImportContacts();
  const saveGroup = useSaveGroup();
  const deleteGroup = useDeleteGroup();
  const blocked = useBlocked();
  const unblock = useUnblockSender();
  const [draft, setDraft] = useState<ContactInput | null>(null);
  const [group, setGroup] = useState<{ name: string; contactIds: string[] } | null>(null);
  const [error, setError] = useState('');

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setError('');
    try {
      await save.mutateAsync(draft);
      setDraft(null);
      toast('Contact saved');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const exportCsv = () => {
    const lines = [CSV_HEADER, ...contacts.map((contact) => [contact.name, contact.email, contact.company, contact.title, contact.phone].map(csvCell).join(','))];
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'flow-contacts.csv';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const importCsv = async (file: File | undefined) => {
    if (!file) return;
    try {
      const lines = (await file.text()).split(/\r?\n/).map((line) => line.split(',')).filter((cells) => cells.some((cell) => cell.trim()));
      const parsed = lines
        .map((cells) => ({ name: (cells[0] ?? '').trim(), email: (cells[1] ?? '').trim(), company: (cells[2] ?? '').trim(), title: (cells[3] ?? '').trim(), phone: (cells[4] ?? '').trim() }))
        .filter((entry) => entry.email.includes('@') && !/^(email|e-mail)$/i.test(entry.email));
      const result = await importMany.mutateAsync(parsed);
      toast(`Imported ${result.added} contact${result.added === 1 ? '' : 's'}`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[180px] flex-1 space-y-1.5">
          <Label htmlFor="contact-search" className="text-[13px]">Find a contact</Label>
          <Input id="contact-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, email or company" />
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => setDraft({ name: '', email: '', company: '', title: '', phone: '' })}>
          <Plus className="mr-1.5 h-3.5 w-3.5" />New contact
        </Button>
        <label className="flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground">
          <Upload className="h-3.5 w-3.5" />
          Import CSV
          <input type="file" accept=".csv,text/csv" hidden onChange={(event) => { void importCsv(event.target.files?.[0]); event.target.value = ''; }} />
        </label>
        <Button type="button" size="sm" variant="ghost" onClick={exportCsv} disabled={contacts.length === 0}>
          <Download className="mr-1.5 h-3.5 w-3.5" />Export
        </Button>
      </div>

      {draft ? (
        <form onSubmit={add} className="space-y-2 rounded-md border border-border p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            {([
              ['name', 'Name', 120], ['email', 'Email', 254], ['company', 'Company', 120], ['title', 'Job title', 120], ['phone', 'Phone', 60],
            ] as const).map(([key, label, max]) => (
              <div key={key} className="space-y-1.5">
                <Label htmlFor={`contact-${key}`} className="text-[13px]">{label}</Label>
                <Input
                  id={`contact-${key}`}
                  type={key === 'email' ? 'email' : 'text'}
                  value={draft[key]}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                  maxLength={max}
                />
              </div>
            ))}
          </div>
          {error ? <p role="alert" className="text-[12px] text-destructive">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={save.isPending}>Save</Button>
          </div>
        </form>
      ) : null}

      {(contactsQuery.isLoading ? null : contacts.length === 0 ? <p className={hint}>No contacts yet. Add one, or import a CSV.</p> : null)}
      {contacts.map((contact) => (
        <div key={contact.id} className={rowClass}>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{contact.name || contact.email}</p>
            <p className="truncate text-[11px] text-muted-foreground">
              {contact.name ? `${contact.email}` : ''}
              {contact.company ? ` · ${contact.company}` : ''}
              {contact.title ? ` · ${contact.title}` : ''}
            </p>
          </div>
          <button type="button" aria-label={`Delete ${contact.email}`} onClick={() => remove.mutate(contact.id, {
            onError: (e) => toast.error((e as Error).message),
          })} className={iconButton}><Trash2 className="h-3.5 w-3.5" /></button>
        </div>
      ))}

      <div className="space-y-2 border-t border-border pt-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[13px] font-medium">Groups</p>
          <Button type="button" size="sm" variant="ghost" onClick={() => setGroup({ name: '', contactIds: [] })}>
            <Plus className="mr-1.5 h-3.5 w-3.5" />New group
          </Button>
        </div>
        <p className={hint}>A group sends to everyone in it: a distribution list.</p>
        {groups.length === 0 ? <p className={hint}>No groups yet.</p> : null}
        {groups.map((entry: MailContactGroup) => (
          <div key={entry.id} className={rowClass}>
            <FolderInput className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{entry.name}</p>
              <p className="truncate text-[11px] text-muted-foreground">{entry.contactIds.length} contact{entry.contactIds.length === 1 ? '' : 's'}</p>
            </div>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-[12px]" onClick={() => setGroup({ name: entry.name, contactIds: entry.contactIds })}>Edit</Button>
            <button type="button" aria-label={`Delete ${entry.name}`} onClick={() => deleteGroup.mutate(entry.id, {
              onError: (e) => toast.error((e as Error).message),
            })} className={iconButton}><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
        ))}
      </div>

      {blocked.data?.length ? (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-[13px] font-medium">Blocked senders</p>
          <p className={hint}>Their mail goes to Junk, and MailTips warn you before writing to them.</p>
          {blocked.data.map((entry) => (
            <div key={entry.id} className={rowClass}>
              <Ban className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{entry.address}</span>
              <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-[12px]" onClick={() => unblock.mutate(entry.id, {
                onError: (e) => toast.error((e as Error).message),
              })}>Unblock</Button>
            </div>
          ))}
        </div>
      ) : null}

      {group ? <GroupDialog draft={group} contacts={contacts} onChange={setGroup} onClose={() => setGroup(null)} save={saveGroup} /> : null}
    </div>
  );
}

function GroupDialog({ draft, contacts, onChange, onClose, save }: {
  draft: { name: string; contactIds: string[] };
  contacts: MailContact[];
  onChange: (draft: { name: string; contactIds: string[] }) => void;
  onClose: () => void;
  save: ReturnType<typeof useSaveGroup>;
}) {
  const toggle = (id: string) => onChange({
    ...draft,
    contactIds: draft.contactIds.includes(id) ? draft.contactIds.filter((entry) => entry !== id) : [...draft.contactIds, id],
  });
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-[15px]">Group</DialogTitle>
          <DialogDescription className="text-[13px]">Everyone in the group is a recipient when you type its name.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="group-name" className="text-[13px]">Name</Label>
          <Input id="group-name" value={draft.name} onChange={(event) => onChange({ ...draft, name: event.target.value })} maxLength={80} autoFocus />
        </div>
        <ul className="max-h-52 space-y-1 overflow-y-auto">
          {contacts.length === 0 ? <li className={hint}>Add contacts first.</li> : null}
          {contacts.map((contact) => (
            <li key={contact.id}>
              <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[13px] hover:bg-muted/60">
                <Checkbox checked={draft.contactIds.includes(contact.id)} onCheckedChange={() => toggle(contact.id)} />
                <span className="min-w-0 truncate">{contact.name || contact.email}</span>
              </label>
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button
            type="button"
            size="sm"
            disabled={save.isPending || !draft.name.trim()}
            onClick={() => save.mutate({ name: draft.name.trim(), contactIds: draft.contactIds }, {
              onError: (e) => toast.error((e as Error).message),
              onSuccess: () => { toast('Group saved'); onClose(); },
            })}
          >
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---- Rules ----

const emptyRule = (): RuleInputDraft => ({
  name: '', enabled: true, account_id: null, match_from: '', match_subject: '', match_to: '', has_attachment: false,
  action_move_role: null, action_move_path: '', action_mark_read: false, action_star: false, action_category: '', action_delete: false,
});

function RulesTab() {
  const accounts = useAccounts();
  const rules = useRules();
  const save = useSaveRule();
  const remove = useDeleteRule();
  const run = useRunRules();
  const categories = useCategories();
  const [draft, setDraft] = useState<RuleInputDraft | null>(null);
  const [error, setError] = useState('');
  const list = accounts.data ?? [];

  const runNow = () => {
    if (list.length === 0) return;
    run.mutate({ accountId: list[0].id, folder: 'INBOX' }, {
      onError: (e) => toast.error((e as Error).message),
      onSuccess: (result) => toast(`Looked at ${result.scanned} messages, ${result.changed} matched a rule`),
    });
  };

  if (draft) {
    const submit = async () => {
      setError('');
      try {
        await save.mutateAsync({
          ...draft,
          action_move_path: draft.action_move_path || null,
          action_category: draft.action_category || null,
        });
        setDraft(null);
        toast('Rule saved');
      } catch (e) {
        setError((e as Error).message);
      }
    };
    return (
      <div className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="rule-name" className="text-[13px]">Rule name</Label>
            <Input id="rule-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} maxLength={80} autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label className="text-[13px]">Mailbox</Label>
            <Select value={draft.account_id ?? 'all'} onValueChange={(value) => setDraft({ ...draft, account_id: value === 'all' ? null : value })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every mailbox</SelectItem>
                {list.map((account) => <SelectItem key={account.id} value={account.id}>{account.email}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-1.5">
          <p className="text-[13px] font-medium">When a message matches</p>
          <div className="grid gap-2 sm:grid-cols-3">
            {([['match_from', 'From contains'], ['match_subject', 'Subject contains'], ['match_to', 'To contains']] as const).map(([key, label]) => (
              <div key={key} className="space-y-1.5">
                <Label htmlFor={`rule-${key}`} className="text-[12px]">{label}</Label>
                <Input id={`rule-${key}`} value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} maxLength={254} />
              </div>
            ))}
          </div>
          <label className="flex items-center gap-2 text-[13px]">
            <Checkbox checked={draft.has_attachment} onCheckedChange={(checked) => setDraft({ ...draft, has_attachment: checked === true })} />
            It has an attachment
          </label>
        </div>

        <div className="space-y-1.5">
          <p className="text-[13px] font-medium">Then</p>
          <div className="flex flex-wrap items-center gap-3">
            <Select
              value={draft.action_move_role ?? 'none'}
              onValueChange={(value) => setDraft({ ...draft, action_move_role: value === 'none' ? null : value as RuleInputDraft['action_move_role'], action_move_path: '' })}
            >
              <SelectTrigger className="h-9 w-40"><SelectValue placeholder="Move to" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Don't move</SelectItem>
                <SelectItem value="inbox">Inbox</SelectItem>
                <SelectItem value="archive">Archive</SelectItem>
                <SelectItem value="spam">Junk</SelectItem>
                <SelectItem value="trash">Trash</SelectItem>
              </SelectContent>
            </Select>
            <Input
              value={draft.action_move_path}
              onChange={(event) => setDraft({ ...draft, action_move_path: event.target.value, action_move_role: event.target.value ? null : draft.action_move_role })}
              placeholder="…or a folder path"
              aria-label="Folder path"
              className="h-9 w-48"
              maxLength={500}
            />
            <Select value={draft.action_category || 'none'} onValueChange={(value) => setDraft({ ...draft, action_category: value === 'none' ? '' : value })}>
              <SelectTrigger className="h-9 w-36"><SelectValue placeholder="Label" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No label</SelectItem>
                {(categories.data ?? []).map((category) => <SelectItem key={category.id} value={category.name}>{category.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap gap-4">
            {([['action_mark_read', 'Mark as read'], ['action_star', 'Star'], ['action_delete', 'Delete']] as const).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 text-[13px]">
                <Checkbox checked={draft[key] === true} onCheckedChange={(checked) => setDraft({ ...draft, [key]: checked === true })} />
                {label}
              </label>
            ))}
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox checked={draft.enabled} onCheckedChange={(checked) => setDraft({ ...draft, enabled: checked === true })} />
              On
            </label>
          </div>
        </div>

        {error ? <p role="alert" className="text-[12px] text-destructive">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
          <Button type="button" size="sm" onClick={() => void submit()} disabled={save.isPending}>Save rule</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className={hint}>Rules change messages by themselves when you run them on a folder.</p>
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" onClick={runNow} disabled={run.isPending || (rules.data?.length ?? 0) === 0}>
            <Play className="mr-1.5 h-3.5 w-3.5" />{run.isPending ? 'Running…' : 'Run rules now'}
          </Button>
          <Button type="button" size="sm" onClick={() => setDraft(emptyRule())}><Plus className="mr-1.5 h-3.5 w-3.5" />New rule</Button>
        </div>
      </div>
      {(rules.data?.length ?? 0) === 0 ? <p className={hint}>No rules yet.</p> : null}
      {(rules.data ?? []).map((rule: MailRule) => (
        <div key={rule.id} className={rowClass}>
          <Checkbox
            checked={rule.enabled}
            aria-label={`${rule.name} is on`}
            onCheckedChange={(checked) => save.mutate({ id: rule.id, enabled: checked === true }, {
              onError: (e) => toast.error((e as Error).message),
            })}
          />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{rule.name}</p>
            <p className="truncate text-[11px] text-muted-foreground">
              {rule.match_from ? `from ${rule.match_from}` : ''}
              {rule.match_subject ? `${rule.match_from ? ' · ' : ''}subject ${rule.match_subject}` : ''}
              {rule.match_to ? `${rule.match_from || rule.match_subject ? ' · ' : ''}to ${rule.match_to}` : ''}
              {rule.has_attachment ? ' · with an attachment' : ''}
              {!rule.match_from && !rule.match_subject && !rule.match_to && !rule.has_attachment ? 'every message' : ''}
            </p>
          </div>
          <Button size="sm" variant="ghost" className="h-7 px-2 text-[12px]" onClick={() => setDraft({
            id: rule.id, name: rule.name, enabled: rule.enabled, account_id: rule.account_id,
            match_from: rule.match_from, match_subject: rule.match_subject, match_to: rule.match_to,
            has_attachment: rule.has_attachment, action_move_role: rule.action_move_role,
            action_move_path: rule.action_move_path ?? '', action_mark_read: rule.action_mark_read,
            action_star: rule.action_star, action_category: rule.action_category ?? '', action_delete: rule.action_delete,
          })}>Edit</Button>
          <button type="button" aria-label={`Delete ${rule.name}`} onClick={() => remove.mutate(rule.id, {
            onError: (e) => toast.error((e as Error).message),
          })} className={iconButton}><Trash2 className="h-3.5 w-3.5" /></button>
        </div>
      ))}
    </div>
  );
}

// ---- Later ----

function LaterTab() {
  const scheduled = useScheduled();
  const cancel = useCancelScheduled();
  return (
    <div className="space-y-3">
      <p className={hint}>Messages Flow sends later. Snoozed conversations come back by themselves.</p>
      {(scheduled.data?.length ?? 0) === 0 ? <p className={hint}>Nothing is waiting to be sent.</p> : null}
      {(scheduled.data ?? []).map((mail) => (
        <div key={mail.id} className={rowClass}>
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{mail.subject || '(no subject)'}</p>
            <p className="truncate text-[11px] text-muted-foreground">
              {new Date(mail.send_at).toLocaleString()}
              {mail.status === 'pending' ? ' · waiting' : ` · ${mail.status}`}
              {mail.error ? ` · ${mail.error}` : ''}
            </p>
          </div>
          {mail.status === 'pending' ? (
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-[12px]" onClick={() => cancel.mutate(mail.id, {
              onError: (e) => toast.error((e as Error).message),
              onSuccess: () => toast('Scheduled message cancelled'),
            })}>Cancel</Button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
