import { useState } from 'react';
import { Ban, Clock, Copy, Flag, Tag, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { useBlockSender, useCategories, useCopyMessages, useSetMeta, useSnooze } from '../prefs-api';
import { laterToday, nextWeek, tomorrowMorning } from '../times';
import { categoryDot, folderIcon } from '../format';
import type { MailFolder } from '../types';

/** "Snooze" as a submenu, for a row or the open message. */
export function SnoozeMenu({ accountId, folder, uids, onDone, children }: {
  accountId: string;
  folder: string;
  uids: number[];
  onDone?: () => void;
  children?: React.ReactNode;
}) {
  const snooze = useSnooze();
  const pick = (until: Date | null) => snooze.mutate(
    { accountId, folder, uids, until },
    {
      onError: (e) => toast.error((e as Error).message),
      onSuccess: () => { toast(until ? `Snoozed until ${until.toLocaleString()}` : 'Back in the list'); onDone?.(); },
    },
  );
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Clock className="mr-2 h-4 w-4 text-muted-foreground" />
        {children ?? 'Snooze'}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-52">
        <DropdownMenuItem onSelect={() => pick(laterToday())}>Later today</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => pick(tomorrowMorning())}>Tomorrow morning</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => pick(nextWeek())}>Next week</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => pick(null)}>Bring back now</DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** A follow-up flag with a date, so a message can be dealt with later. */
export function FollowUpMenu({ accountId, folder, uid, onDone, children }: {
  accountId: string;
  folder: string;
  uid: number;
  onDone?: () => void;
  children?: React.ReactNode;
}) {
  const meta = useSetMeta();
  const set = (date: Date | null) => meta.mutate(
    { accountId, folder, uids: [uid], follow_up_at: date?.toISOString() ?? null },
    {
      onError: (e) => toast.error((e as Error).message),
      onSuccess: () => { toast(date ? `Following up ${date.toLocaleDateString()}` : 'Follow-up cleared'); onDone?.(); },
    },
  );
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Flag className="mr-2 h-4 w-4 text-muted-foreground" />
        {children ?? 'Follow up'}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-48">
        <DropdownMenuItem onSelect={() => set(laterToday())}>Today</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => set(tomorrowMorning())}>Tomorrow</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => set(nextWeek())}>Next week</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => set(null)}>Clear follow-up</DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** Chooses the categories on one or more messages. */
export function CategoryDialog({ accountId, folder, uids, current, onClose }: {
  accountId: string;
  folder: string;
  uids: number[];
  current: string[];
  onClose: () => void;
}) {
  const categories = useCategories();
  const meta = useSetMeta();
  const [chosen, setChosen] = useState<string[]>(current);
  const toggle = (name: string) => setChosen((list) => (list.includes(name) ? list.filter((c) => c !== name) : [...list, name]));
  const save = () => meta.mutate({ accountId, folder, uids, categories: chosen }, {
    onSuccess: () => { toast('Categories saved'); onClose(); },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-[15px]">Categories</DialogTitle>
          <DialogDescription className="text-[13px]">Coloured labels for one message or a whole selection.</DialogDescription>
        </DialogHeader>
        {(categories.data?.length ?? 0) === 0 ? (
          <p className="text-[13px] text-muted-foreground">No categories yet. Add some in Mail settings → Categories.</p>
        ) : (
          <ul className="max-h-72 space-y-1 overflow-y-auto">
            {categories.data!.map((category) => (
              <li key={category.id}>
                <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-muted/60">
                  <Checkbox checked={chosen.includes(category.name)} onCheckedChange={() => toggle(category.name)} />
                  <span className={cn('h-2.5 w-2.5 rounded-full', categoryDot(category.color))} aria-hidden />
                  {category.name}
                </label>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="button" onClick={save} disabled={meta.isPending}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Copies messages into another folder, leaving the originals where they are. */
export function CopyMenu({ accountId, folder, uids, folders, onDone, children }: {
  accountId: string;
  folder: string;
  uids: number[];
  folders: MailFolder[] | null;
  onDone?: () => void;
  children?: React.ReactNode;
}) {
  const copy = useCopyMessages();
  const destinations = (folders ?? []).filter((entry) => entry.path !== folder);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={destinations.length === 0}>
        <Copy className="mr-2 h-4 w-4 text-muted-foreground" />
        {children ?? 'Copy to'}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-80 w-56 overflow-y-auto">
        <DropdownMenuLabel className="text-[12px] font-medium text-muted-foreground">Copy to</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {destinations.map((entry) => {
          const Icon = folderIcon(entry.role);
          return (
            <DropdownMenuItem key={entry.path} onSelect={() => copy.mutate({ accountId, folder, uids, to: entry.path }, {
              onError: (e) => toast.error((e as Error).message),
              onSuccess: () => { toast(`Copied to ${entry.name}`); onDone?.(); },
            })}>
              <Icon className="mr-2 h-4 w-4 text-muted-foreground" />
              <span className="truncate">{entry.name}</span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** Blocks a sender: their new mail goes to Junk and they warn in MailTips. */
export function BlockSenderItem({ accountId, folder, address, phishing, onDone }: {
  accountId: string;
  folder: string;
  address: string;
  phishing?: boolean;
  onDone?: () => void;
}) {
  const block = useBlockSender();
  return (
    <DropdownMenuItem onSelect={() => block.mutate({ accountId, folder, address, phishing }, {
      onError: (e) => toast.error((e as Error).message),
      onSuccess: (result) => {
        toast.success(phishing ? 'Reported. The sender is blocked.' : `${address} is blocked`);
        if (result.moved > 0) toast(`Moved ${result.moved} message${result.moved === 1 ? '' : 's'} to Junk`);
        onDone?.();
      },
    })}>
      <Ban className="mr-2 h-4 w-4 text-muted-foreground" />
      {phishing ? 'Report phishing' : 'Block sender'}
    </DropdownMenuItem>
  );
}

/** Removes a category from a message while reading it. */
export function RemoveCategoryItem({ accountId, folder, uid, name, categories, onDone }: {
  accountId: string;
  folder: string;
  uid: number;
  name: string;
  categories: string[];
  onDone?: () => void;
}) {
  const meta = useSetMeta();
  return (
    <DropdownMenuItem onSelect={() => meta.mutate({ accountId, folder, uids: [uid], categories: categories.filter((c) => c !== name) }, {
      onError: (e) => toast.error((e as Error).message),
      onSuccess: onDone,
    })}>
      <Tag className="mr-2 h-4 w-4 text-muted-foreground" />
      <span className="truncate">Remove “{name}”</span>
    </DropdownMenuItem>
  );
}

/** Deletes for good, said plainly, for a menu that is not the toolbar. */
export function DeleteItem({ onSelect }: { onSelect: () => void }) {
  return (
    <DropdownMenuItem onSelect={onSelect} className="text-destructive focus:text-destructive">
      <Trash2 className="mr-2 h-4 w-4" />
      Delete
    </DropdownMenuItem>
  );
}
