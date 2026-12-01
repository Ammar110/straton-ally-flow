import type { DefaultRole, DriveFile, DriveFolder, DriveRole, ItemKind, NoteColor } from './types';

export const ROLE_LABEL: Record<DriveRole, string> = { viewer: 'Viewer', editor: 'Editor', manager: 'Manager' };
export const DEFAULT_ROLE_LABEL: Record<DefaultRole, string> = {
  none: 'Only added people',
  viewer: 'Everyone can view',
  editor: 'Everyone can edit',
};
export const NOTE_COLORS: NoteColor[] = ['yellow', 'blue', 'green', 'pink', 'violet'];

export const canEdit = (role: DriveRole | null | undefined) => role === 'editor' || role === 'manager';
export const canManage = (role: DriveRole | null | undefined) => role === 'manager';

export const driveHref = (driveId: string, folderId?: string | null) =>
  folderId ? `/drive/${driveId}/folder/${folderId}` : `/drive/${driveId}`;

export function formatSize(bytes: number | null | undefined) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** i;
  return `${i === 0 ? value : value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

export const extensionOf = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '');

export type FileType = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'sheet' | 'doc' | 'slides' | 'archive' | 'other';

const EXTENSIONS: Record<Exclude<FileType, 'other'>, string[]> = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp'],
  video: ['mp4', 'webm', 'mov', 'mkv', 'avi'],
  audio: ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'],
  pdf: ['pdf'],
  text: ['txt', 'md', 'json', 'xml', 'log', 'yaml', 'yml', 'ini', 'sql', 'html', 'css', 'js', 'ts'],
  sheet: ['csv', 'xls', 'xlsx', 'ods'],
  doc: ['doc', 'docx', 'rtf', 'odt'],
  slides: ['ppt', 'pptx', 'odp', 'key'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz'],
};

export function fileType(name: string, mime: string | null): FileType {
  const ext = extensionOf(name);
  for (const [type, list] of Object.entries(EXTENSIONS)) if (list.includes(ext)) return type as FileType;
  const m = (mime ?? '').toLowerCase();
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (m === 'application/pdf') return 'pdf';
  if (m.startsWith('text/')) return 'text';
  return 'other';
}

/** Folder chain from the top of the drive down to `folderId`. Safe against bad data. */
export function folderPath(folders: DriveFolder[], folderId: string | null | undefined): DriveFolder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path: DriveFolder[] = [];
  const seen = new Set<string>();
  let current = folderId ? byId.get(folderId) : undefined;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current);
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return path;
}

export const compareNames = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** Every folder in tree order, leaving out `excludeId` and everything inside it. */
export function flattenFolders(folders: DriveFolder[], excludeId?: string): { folder: DriveFolder; depth: number }[] {
  const children = new Map<string | null, DriveFolder[]>();
  for (const f of folders) {
    const list = children.get(f.parent_id);
    if (list) list.push(f);
    else children.set(f.parent_id, [f]);
  }
  const out: { folder: DriveFolder; depth: number }[] = [];
  const visit = (parent: string | null, depth: number) => {
    for (const folder of [...(children.get(parent) ?? [])].sort((a, b) => compareNames(a.name, b.name))) {
      if (folder.id === excludeId) continue;
      out.push({ folder, depth });
      visit(folder.id, depth + 1);
    }
  };
  visit(null, 0);
  return out;
}

export type SortKey = 'name' | 'size' | 'date';
export interface Sort {
  key: SortKey;
  desc: boolean;
}

export interface Entry {
  kind: ItemKind;
  id: string;
  name: string;
  size: number;
  date: string;
  file?: DriveFile;
}

/** Folders first, then files, each sorted the chosen way. */
export function buildEntries(folders: DriveFolder[], files: DriveFile[], sizes: Map<string, number> | undefined, sort: Sort): Entry[] {
  const entries: Entry[] = [
    ...folders.map((f): Entry => ({ kind: 'folder', id: f.id, name: f.name, size: sizes?.get(f.id) ?? 0, date: f.created_at })),
    ...files.map((f): Entry => ({ kind: 'file', id: f.id, name: f.name, size: f.size_bytes, date: f.created_at, file: f })),
  ];
  const dir = sort.desc ? -1 : 1;
  return entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
    if (sort.key === 'size' && a.size !== b.size) return (a.size - b.size) * dir;
    if (sort.key === 'date' && a.date !== b.date) return a.date.localeCompare(b.date) * dir;
    return compareNames(a.name, b.name) * (sort.key === 'name' ? dir : 1);
  });
}
