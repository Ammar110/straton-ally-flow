import { useEffect, useState, type FormEvent } from 'react';
import { BellOff, Bell, Headphones, SmilePlus, UserCheck, UserMinus, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useMyStatus, statusTitle, untilLabel, type StatusRow } from '../presence';
import { CLEAR_CHOICES, END_LABEL, FOCUS, FOCUS_CHOICES, PAUSE_CHOICES, STATUS_EMOJI, STATUS_PRESETS, endOf, type EndChoice } from '../status-options';

const failed = (error: unknown) => toast.error(error instanceof Error ? error.message : 'Your status could not be saved');

/** The status part of the account menu. `onEdit` opens the dialog, which must live outside the menu. */
export function StatusMenuItems({ onEdit }: { onEdit: () => void }) {
  const { status, save } = useMyStatus();
  const set = (patch: Partial<Omit<StatusRow, 'user_id'>>, message: string) => void save(patch).then(() => toast.success(message), failed);
  const title = statusTitle(status);
  const inFocus = status.focus;

  return (
    <>
      <DropdownMenuItem onSelect={onEdit} className="gap-2 rounded-md border border-border">
        {title ? (
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px]">{title}</span>
            {status.clearsAt ? <span className="block text-[11px] text-muted-foreground">{untilLabel(status.clearsAt)}</span> : null}
          </span>
        ) : (
          <>
            <SmilePlus className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="text-[13px] text-muted-foreground">Set a status</span>
          </>
        )}
      </DropdownMenuItem>
      {title && !inFocus ? (
        <DropdownMenuItem onSelect={() => set({ emoji: '', text: '', clears_at: null }, 'Status cleared')}>
          <X className="mr-2 h-4 w-4" /> Clear status
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onSelect={() => set({ away: !status.away }, status.away ? 'You are shown as online' : 'You are shown as away')}>
        {status.away ? <UserCheck className="mr-2 h-4 w-4" /> : <UserMinus className="mr-2 h-4 w-4" />}
        {status.away ? 'Set yourself as online' : 'Set yourself as away'}
      </DropdownMenuItem>
      {inFocus ? (
        <DropdownMenuItem onSelect={() => set({ focus: false, dnd_until: null, emoji: '', text: '', clears_at: null }, 'Focus mode is off')}>
          <Headphones className="mr-2 h-4 w-4 text-primary" /> Turn off focus mode
          <span className="ml-auto pl-2 text-[11px] text-muted-foreground">{untilLabel(status.pausedUntil)}</span>
        </DropdownMenuItem>
      ) : (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Headphones className="mr-2 h-4 w-4" /> Focus mode
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-60">
            <p className="px-2 py-1.5 text-[12px] text-muted-foreground">No sounds, calls or popups. Others see that you are focusing.</p>
            {FOCUS_CHOICES.map((c) => (
              <DropdownMenuItem
                key={c}
                onSelect={() => {
                  const until = endOf(c);
                  set({ ...FOCUS, clears_at: until, dnd_until: until, focus: true }, `Focus mode is on ${untilLabel(until)}`);
                }}
              >
                {END_LABEL[c]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      {!inFocus && status.pausedUntil ? (
        <DropdownMenuItem onSelect={() => set({ dnd_until: null }, 'Notifications are on')}>
          <Bell className="mr-2 h-4 w-4" /> Resume notifications
          <span className="ml-auto pl-2 text-[11px] text-muted-foreground">{untilLabel(status.pausedUntil)}</span>
        </DropdownMenuItem>
      ) : null}
      {!inFocus && !status.pausedUntil ? (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <BellOff className="mr-2 h-4 w-4" /> Pause notifications
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {PAUSE_CHOICES.map((c) => (
              <DropdownMenuItem
                key={c}
                onSelect={() => {
                  const until = endOf(c);
                  set({ dnd_until: until }, `Notifications are paused ${untilLabel(until)}`);
                }}
              >
                {END_LABEL[c]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      ) : null}
      <DropdownMenuSeparator />
    </>
  );
}

export function StatusDialog({ onClose }: { onClose: () => void }) {
  const { status, save, saving } = useMyStatus();
  const [emoji, setEmoji] = useState(status.emoji);
  const [text, setText] = useState(status.text);
  // "Keep" leaves the end of the status that is being edited as it is.
  const [ends, setEnds] = useState<EndChoice | 'keep'>(status.clearsAt ? 'keep' : 'never');
  const [pause, setPause] = useState(false);
  const [picking, setPicking] = useState(false);
  const empty = !emoji && !text.trim();
  const until = ends === 'keep' ? status.clearsAt : endOf(ends);

  // Pausing without an end would be forgotten.
  useEffect(() => {
    if (!until) setPause(false);
  }, [until]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await save({
        emoji: empty ? '' : emoji || '💬',
        text: text.trim(),
        clears_at: empty ? null : until,
        ...(status.focus ? { focus: false, dnd_until: null } : {}),
        ...(pause && until ? { dnd_until: until } : {}),
      });
      onClose();
    } catch (error) {
      failed(error);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Set a status</DialogTitle>
          <DialogDescription>Everyone in Flow sees it next to your name.</DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <div className="flex gap-2">
            <Popover open={picking} onOpenChange={setPicking}>
              <PopoverTrigger asChild>
                <Button type="button" variant="outline" size="icon" className="h-10 w-10 shrink-0 text-lg" aria-label="Choose an emoji">
                  {emoji || <SmilePlus className="h-4 w-4 text-muted-foreground" />}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-auto p-2">
                <div className="grid grid-cols-8 gap-0.5">
                  {STATUS_EMOJI.map((e) => (
                    <button
                      key={e}
                      type="button"
                      aria-label={`Use ${e}`}
                      onClick={() => {
                        setEmoji(e);
                        setPicking(false);
                      }}
                      className="flex h-8 w-8 items-center justify-center rounded text-lg hover:bg-muted"
                    >
                      {e}
                    </button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
            <Input autoFocus value={text} maxLength={100} onChange={(e) => setText(e.target.value)} placeholder="What's your status?" aria-label="Status" />
            {!empty ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-10 w-10 shrink-0"
                aria-label="Clear"
                onClick={() => {
                  setEmoji('');
                  setText('');
                }}
              >
                <X className="h-4 w-4" />
              </Button>
            ) : null}
          </div>
          {empty ? (
            <ul aria-label="Suggestions">
              {STATUS_PRESETS.map((p) => (
                <li key={p.text}>
                  <button
                    type="button"
                    onClick={() => {
                      setEmoji(p.emoji);
                      setText(p.text);
                      setEnds(p.ends);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted"
                  >
                    <span className="text-base">{p.emoji}</span>
                    <span className="flex-1">{p.text}</span>
                    <span className="text-[12px] text-muted-foreground">{END_LABEL[p.ends]}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="status-ends">Clear after</Label>
                <Select value={ends} onValueChange={(v) => setEnds(v as EndChoice | 'keep')}>
                  <SelectTrigger id="status-ends" className="h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {status.clearsAt ? <SelectItem value="keep">As it is ({untilLabel(status.clearsAt)})</SelectItem> : null}
                    {CLEAR_CHOICES.map((c) => (
                      <SelectItem key={c} value={c}>
                        {END_LABEL[c]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {until ? (
                <div className="flex items-center gap-2">
                  <Checkbox id="status-pause" checked={pause} onCheckedChange={(v) => setPause(v === true)} />
                  <Label htmlFor="status-pause" className="cursor-pointer font-normal">
                    Pause notifications meanwhile
                  </Label>
                </div>
              ) : null}
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || (empty && !statusTitle(status))}>
              {empty && statusTitle(status) ? 'Clear status' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
