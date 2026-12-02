/** Slack-style labels on channel messages. Stored in the message's metadata. */
export const MESSAGE_LABELS = [
  { id: 'important', label: 'Important', className: 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300' },
  { id: 'decision', label: 'Decision', className: 'border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300' },
  { id: 'action', label: 'Action needed', className: 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300' },
  { id: 'question', label: 'Question', className: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300' },
  { id: 'fyi', label: 'FYI', className: 'border-border bg-muted text-muted-foreground' },
  { id: 'blocked', label: 'Blocked', className: 'border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300' },
] as const;

export function labelsOf(metadata: Record<string, unknown> | undefined): string[] {
  const value = metadata?.labels;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export function labelDefinition(id: string) {
  return MESSAGE_LABELS.find((label) => label.id === id);
}
