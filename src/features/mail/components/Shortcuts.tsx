import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { closeShortcuts, useMailUi } from '../ui-store';

const SHORTCUTS: { keys: string; action: string }[] = [
  { keys: 'C', action: 'Write a new message' },
  { keys: '/', action: 'Search this folder' },
  { keys: '?', action: 'Show these shortcuts' },
  { keys: 'Ctrl + Enter', action: 'Send the message you are writing' },
  { keys: 'Esc', action: 'Close a dialog' },
];

/** The keys Mail answers to, from the "?" key or the sidebar's Help row. */
export function ShortcutsDialog() {
  const ui = useMailUi();
  if (!ui.shortcuts) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) closeShortcuts(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-[15px]">Keyboard shortcuts</DialogTitle>
          <DialogDescription className="text-[13px]">Type outside a text field.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y divide-border">
          {SHORTCUTS.map((shortcut) => (
            <li key={shortcut.keys} className="flex items-center gap-3 py-2 text-[13px]">
              <kbd className="shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">{shortcut.keys}</kbd>
              <span className="min-w-0 flex-1">{shortcut.action}</span>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
