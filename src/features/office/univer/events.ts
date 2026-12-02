/**
 * Which Univer commands matter to Flow. Kept apart from UniverHost so it can be
 * tested without loading Univer.
 */

/** Univer's CommandType.MUTATION: the changes that end up in a snapshot. */
export const MUTATION = 2;

export interface CommandEventLike {
  id: string;
  type?: number;
  params?: unknown;
}

/**
 * Whether an executed command changed the file itself. Univer also runs mutations on
 * its own cell-editor document and posts formula-progress notices; those are left out,
 * so selecting a cell doesn't read as "Unsaved changes".
 */
export function changesFile(event: CommandEventLike, unitId: string): boolean {
  if (event.type !== MUTATION) return false;
  if (/^formula\.mutation\.set-.*calculation/.test(event.id)) return false;
  const target = (event.params as { unitId?: unknown } | null | undefined)?.unitId;
  return typeof target !== 'string' || target === unitId;
}

/**
 * Whether a read-only editor should refuse a command: opening the cell editor, or any
 * change to the file. Univer's own read-only switch still lets a cell editor open.
 */
export function blockedWhenReadOnly(event: CommandEventLike, unitId: string): boolean {
  if (event.id === 'sheet.operation.set-cell-edit-visible') {
    return (event.params as { visible?: unknown } | null | undefined)?.visible === true;
  }
  return changesFile(event, unitId);
}
