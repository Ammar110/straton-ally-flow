import { useMemo, useState } from 'react';
import { Pencil, Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DEFAULT_QUICK_EMOJI, EMOJI_GROUPS, MAX_QUICK_EMOJI, searchEmoji } from '../emoji';

const GROUP_ICON: Record<string, string> = {
  'Smileys & people': '😀',
  'Animals & nature': '🐻',
  'Food & drink': '🍔',
  Activities: '⚽',
  'Travel & places': '🚗',
  'Objects & work': '💼',
  Symbols: '❤️',
};

/**
 * The reaction picker: any emoji, not just the handful in the toolbar, and the
 * quick reactions on hover can be changed here instead of being fixed for
 * everybody.
 */
export function EmojiPicker({
  onPick,
  quick,
  onQuickChange,
  className,
}: {
  onPick: (emoji: string) => void;
  /** Reactions shown on a hovered message. */
  quick?: string[];
  /** Offered only where the shortcuts can actually be stored. */
  onQuickChange?: (next: string[]) => void;
  className?: string;
}) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState(EMOJI_GROUPS[0].label);
  const [editing, setEditing] = useState(false);
  const results = useMemo(() => searchEmoji(query), [query]);
  const shortcuts = quick ?? DEFAULT_QUICK_EMOJI;
  const shown = EMOJI_GROUPS.find((entry) => entry.label === group) ?? EMOJI_GROUPS[0];

  const choose = (emoji: string) => {
    if (!editing || !onQuickChange) {
      onPick(emoji);
      return;
    }
    if (shortcuts.includes(emoji)) return;
    onQuickChange([...shortcuts, emoji].slice(0, MAX_QUICK_EMOJI));
  };

  const emojiButton = ({ char, name }: { char: string; name: string }) => (
    <button
      key={char}
      type="button"
      onClick={() => choose(char)}
      title={name}
      aria-label={editing ? `Add ${name} to quick reactions` : `React with ${char}`}
      className={cn(
        'flex h-7 w-7 items-center justify-center rounded text-[17px] leading-none transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        editing && shortcuts.includes(char) && 'bg-primary/10',
      )}
    >
      {char}
    </button>
  );

  return (
    <div className={cn('w-[276px] p-2', className)}>
      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Find an emoji"
            aria-label="Search emoji"
            className="h-7 w-full rounded-md border border-input bg-background pl-7 pr-2 text-[12px] outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        {onQuickChange ? (
          <button
            type="button"
            aria-pressed={editing}
            aria-label={editing ? 'Finish editing quick reactions' : 'Edit quick reactions'}
            title={editing ? 'Done' : 'Edit the reactions shown on hover'}
            onClick={() => setEditing((value) => !value)}
            className={cn(
              'flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              editing && 'bg-primary/10 text-primary',
            )}
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden />
          </button>
        ) : null}
      </div>

      {editing ? (
        <p className="mt-1.5 rounded-md bg-primary/5 px-2 py-1 text-[10.5px] leading-snug text-primary">
          Pick any emoji to add it to your quick reactions.
        </p>
      ) : null}

      {query ? null : (
        <div className="mt-1.5 flex items-center gap-0.5" role="group" aria-label="Emoji categories">
          {EMOJI_GROUPS.map((entry) => (
            <button
              key={entry.label}
              type="button"
              aria-pressed={entry.label === shown.label}
              aria-label={entry.label}
              title={entry.label}
              onClick={() => setGroup(entry.label)}
              className={cn(
                'flex h-6 w-7 items-center justify-center rounded text-[13px] leading-none transition-colors hover:bg-muted',
                entry.label === shown.label ? 'bg-muted' : 'opacity-60',
              )}
            >
              {GROUP_ICON[entry.label] ?? entry.emojis[0].char}
            </button>
          ))}
        </div>
      )}

      <div className="mt-1 max-h-[186px] overflow-y-auto pr-0.5">
        {query && results.length === 0 ? (
          <p className="px-1 py-6 text-center text-[12px] text-muted-foreground">Nothing matches “{query}”.</p>
        ) : (
          <div className="grid grid-cols-8 gap-0.5">{(query ? results : shown.emojis).map(emojiButton)}</div>
        )}
      </div>

      {onQuickChange && shortcuts.length > 0 ? (
        <div className="mt-1.5 border-t border-border pt-1.5">
          <p className="px-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70">Quick reactions</p>
          <div className="mt-0.5 flex flex-wrap items-center gap-0.5">
            {shortcuts.map((emoji) => (
              <span key={emoji} className="relative">
                <span className="flex h-7 w-7 items-center justify-center text-[17px] leading-none">{emoji}</span>
                {editing ? (
                  <button
                    type="button"
                    aria-label={`Remove ${emoji} from quick reactions`}
                    onClick={() => onQuickChange(shortcuts.filter((value) => value !== emoji))}
                    className="absolute -right-1 -top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-destructive text-destructive-foreground hover:opacity-90"
                  >
                    <X className="h-2 w-2" aria-hidden />
                  </button>
                ) : null}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
