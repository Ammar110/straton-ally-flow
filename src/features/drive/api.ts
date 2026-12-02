import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useChatSocket } from '@/features/chat/useChatSocket';
import { driveFetch } from './server';
import type {
  DefaultRole,
  Drive,
  DriveFile,
  DriveFolder,
  DriveMember,
  DriveNote,
  DriveNoteComment,
  DriveActivity,
  DriveRole,
  DriveSearchHit,
  DriveShare,
  DriveStatus,
  ItemKind,
  LegacyImport,
  NoteColor,
  TrashItem,
} from './types';

// The generated types don't know the drive tables until they are regenerated
// after the migration is pushed; keep a narrow untyped handle here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export const driveKeys = {
  drives: () => ['drive', 'drives'] as const,
  status: () => ['drive', 'status'] as const,
  contents: (driveId: string) => ['drive', 'contents', driveId] as const,
  folders: (driveId: string) => ['drive', 'contents', driveId, 'folders'] as const,
  sizes: (driveId: string) => ['drive', 'contents', driveId, 'sizes'] as const,
  files: (driveId: string, folderId: string | null) => ['drive', 'contents', driveId, 'files', folderId] as const,
  trash: (driveId: string) => ['drive', 'contents', driveId, 'trash'] as const,
  members: (driveId: string) => ['drive', 'members', driveId] as const,
  notes: (driveId: string) => ['drive', 'notes', driveId] as const,
  noteSearch: (driveId: string, query: string) => ['drive', 'notes-search', driveId, query] as const,
  notePreviews: (driveId: string, noteIds?: string[]) => ['drive', 'note-previews', driveId, ...(noteIds ? [noteIds] : [])] as const,
  unreadActivity: () => ['drive', 'unread-activity'] as const,
  noteComments: (noteId: string) => ['drive', 'note-comments', noteId] as const,
  activity: (driveId: string, page: number) => ['drive', 'activity', driveId, page] as const,
  shares: (fileId: string) => ['drive', 'shares', fileId] as const,
  search: (q: string) => ['drive', 'search', q] as const,
};

type Result<T> = { data: T | null; error: { message: string; code?: string } | null };

function unwrap<T>(result: Result<T>): T {
  if (result.error) throw new Error(result.error.message);
  return result.data as T;
}

const PAGE = 1000;

/** PostgREST returns at most 1000 rows per request; read every page. */
async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<Result<T[]>>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const batch = unwrap(await page(from, from + PAGE - 1)) ?? [];
    rows.push(...batch);
    if (batch.length < PAGE) return rows;
  }
}

const FOLDER_COLUMNS = 'id, drive_id, parent_id, name, created_by, created_at, updated_at';
const FILE_COLUMNS = 'id, drive_id, folder_id, name, size_bytes, mime_type, uploaded_by, uploaded_by_name, created_at, updated_at';
const TRASH_COLUMNS = 'id, name, deleted_at, deleted_by, trash_id';

// ------------------------------------------------------------------ queries

export function useDrives() {
  return useQuery({
    queryKey: driveKeys.drives(),
    queryFn: async () => unwrap<Drive[]>(await db.rpc('get_my_drives')) ?? [],
    // An unlocked drive locks itself again: notice when that happens.
    refetchInterval: (query) => {
      const ends = (query.state.data ?? []).flatMap((d) => (d.unlocked_until ? [Date.parse(d.unlocked_until) - Date.now()] : []));
      return ends.length > 0 ? Math.min(Math.max(Math.min(...ends) + 1000, 5000), 2 ** 31 - 1) : false;
    },
  });
}

export function useDrive(driveId: string | undefined) {
  const query = useDrives();
  return { ...query, drive: query.data?.find((d) => d.id === driveId) };
}

/** Is the file server set up, and how large may a file be. */
export function useDriveStatus() {
  return useQuery({
    queryKey: driveKeys.status(),
    staleTime: 5 * 60_000,
    queryFn: () => driveFetch<DriveStatus>('/status'),
  });
}

/** What can be read changes with a lock, so nothing read before may stay on screen. */
async function accessChanged(queryClient: QueryClient, driveId: string) {
  await queryClient.invalidateQueries({ queryKey: driveKeys.drives() });
  for (const queryKey of [driveKeys.contents(driveId), driveKeys.notes(driveId), ['drive', 'notes-search', driveId], driveKeys.notePreviews(driveId), driveKeys.members(driveId), ['drive', 'note-comments'], ['drive', 'activity', driveId], ['drive', 'shares'], ['drive', 'search']]) {
    void queryClient.resetQueries({ queryKey });
  }
}

export function useUnlockDrive(driveId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (password: string) => driveFetch<{ unlockedUntil: string }>(`/drives/${driveId}/unlock`, { method: 'POST', json: { password } }),
    onSuccess: () => accessChanged(queryClient, driveId),
  });
}

export function useLockDrive(driveId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => unwrap(await db.rpc('drive_lock', { _drive_id: driveId })),
    onSuccess: () => accessChanged(queryClient, driveId),
  });
}

export function useDrivePasswordMutations(driveId: string) {
  const queryClient = useQueryClient();
  const onSuccess = () => queryClient.invalidateQueries({ queryKey: driveKeys.drives() });
  return {
    setPassword: useMutation({
      mutationFn: (value: { password: string; scope: 'open' | 'edit' }) =>
        driveFetch<{ scope: 'open' | 'edit' }>(`/drives/${driveId}/password`, { method: 'POST', json: value }),
      onSuccess,
    }),
    removePassword: useMutation({
      mutationFn: () => driveFetch<{ removed: boolean }>(`/drives/${driveId}/password`, { method: 'DELETE' }),
      onSuccess,
    }),
  };
}

export function useEmptyTrash(driveId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => driveFetch<{ queued: number }>(`/drives/${driveId}/empty-trash`, { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: driveKeys.trash(driveId) });
      void queryClient.invalidateQueries({ queryKey: driveKeys.contents(driveId) });
      void queryClient.invalidateQueries({ queryKey: driveKeys.drives() });
    },
  });
}

const LEGACY_KEY = ['drive', 'legacy-import'] as const;

/** Finding the old drive's files: what the server is doing, starting a search, and importing the result. */
export function useLegacyImport() {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: LEGACY_KEY,
    queryFn: () => driveFetch<LegacyImport>('/legacy-import'),
    refetchInterval: (query) => (query.state.data?.state === 'scanning' || query.state.data?.state === 'importing' ? 1500 : false),
  });
  const onSuccess = (data: LegacyImport) => queryClient.setQueryData(LEGACY_KEY, data);
  return {
    status,
    scan: useMutation({
      mutationFn: (database: File | null) => driveFetch<LegacyImport>('/legacy-import/scan', { method: 'POST', body: database ?? undefined }),
      onSuccess,
    }),
    run: useMutation({
      mutationFn: (v: { driveId: string; photos: boolean }) => driveFetch<LegacyImport>('/legacy-import/run', { method: 'POST', json: v }),
      onSuccess,
    }),
  };
}

export function useFolders(driveId: string) {
  return useQuery({
    queryKey: driveKeys.folders(driveId),
    queryFn: () =>
      fetchAll<DriveFolder>((from, to) =>
        db.from('drive_folders').select(FOLDER_COLUMNS).eq('drive_id', driveId).is('deleted_at', null).order('id').range(from, to),
      ),
  });
}

export function useFolderSizes(driveId: string) {
  return useQuery({
    queryKey: driveKeys.sizes(driveId),
    queryFn: async () => {
      const rows = await fetchAll<{ folder_id: string; size_bytes: number }>((from, to) =>
        db.rpc('drive_folder_sizes', { _drive_id: driveId }).order('folder_id').range(from, to),
      );
      return new Map(rows.map((r) => [r.folder_id, Number(r.size_bytes)]));
    },
  });
}

export function useFiles(driveId: string, folderId: string | null) {
  return useQuery({
    queryKey: driveKeys.files(driveId, folderId),
    queryFn: () =>
      fetchAll<DriveFile>((from, to) => {
        const q = db.from('drive_files').select(FILE_COLUMNS).eq('drive_id', driveId).is('deleted_at', null);
        return (folderId ? q.eq('folder_id', folderId) : q.is('folder_id', null)).order('id').range(from, to);
      }),
  });
}

/** Items that were deleted themselves (not the contents of a deleted folder). */
export function useTrash(driveId: string, enabled: boolean) {
  return useQuery({
    queryKey: driveKeys.trash(driveId),
    enabled,
    queryFn: async (): Promise<TrashItem[]> => {
      type Row = Omit<TrashItem, 'kind'> & { trash_id: string };
      const read = async (kind: ItemKind, table: string, columns: string) =>
        (
          await fetchAll<Row>((from, to) =>
            db.from(table).select(columns).eq('drive_id', driveId).not('trash_id', 'is', null).order('id').range(from, to),
          )
        )
          .filter((r) => r.trash_id === r.id)
          .map(
            (r): TrashItem => ({
              kind,
              id: r.id,
              name: r.name,
              size_bytes: r.size_bytes ?? null,
              mime_type: r.mime_type ?? null,
              deleted_at: r.deleted_at,
              deleted_by: r.deleted_by,
            }),
          );
      const [folders, files] = await Promise.all([
        read('folder', 'drive_folders', TRASH_COLUMNS),
        read('file', 'drive_files', `${TRASH_COLUMNS}, size_bytes, mime_type`),
      ]);
      return [...folders, ...files].sort((a, b) => b.deleted_at.localeCompare(a.deleted_at));
    },
  });
}

export function useMembers(driveId: string, enabled: boolean) {
  return useQuery({
    queryKey: driveKeys.members(driveId),
    enabled,
    queryFn: async () =>
      unwrap<DriveMember[]>(await db.from('drive_members').select('user_id, role').eq('drive_id', driveId).order('created_at')) ?? [],
  });
}

export function useNotes(driveId: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: driveKeys.notes(driveId),
    queryFn: async () =>
      unwrap<DriveNote[]>(
        await db
          .from('drive_notes')
          .select('id, drive_id, title, body, color, created_by, created_by_name, created_at, updated_at')
          .eq('drive_id', driveId)
          .order('updated_at', { ascending: false })
          .limit(500),
      ) ?? [],
  });
}

export function useNoteSearch(driveId: string, query: string, enabled = true) {
  return useQuery({
    queryKey: driveKeys.noteSearch(driveId, query),
    enabled: enabled && query.trim().length >= 2,
    queryFn: async () => unwrap<DriveNote[]>(await db.rpc('search_drive_notes', { _drive_id: driveId, _query: query.trim() })) ?? [],
  });
}

export interface NotePreview {
  note_id: string;
  comment_count: number;
  comments: Pick<DriveNoteComment, 'id' | 'author_id' | 'body' | 'created_at'>[];
}

export function useNotePreviews(driveId: string, noteIds: string[], enabled = true) {
  return useQuery({
    queryKey: driveKeys.notePreviews(driveId, noteIds),
    enabled: enabled && noteIds.length > 0,
    queryFn: async () => unwrap<NotePreview[]>(await db.rpc('get_drive_note_previews', { _drive_id: driveId, _note_ids: noteIds })) ?? [],
  });
}

export interface DriveUnreadActivity { drive_id: string; unread_count: number }
export function useDriveUnreadActivity(enabled = true) {
  return useQuery({
    queryKey: driveKeys.unreadActivity(), enabled, refetchInterval: 30_000,
    queryFn: async () => unwrap<DriveUnreadActivity[]>(await db.rpc('get_drive_unread_activity')) ?? [],
  });
}

export async function markDriveActivitySeen(driveId: string, seenThrough: string, queryClient: QueryClient) {
  unwrap(await db.rpc('mark_drive_activity_seen', { _drive_id: driveId, _seen_through: seenThrough }));
  await queryClient.invalidateQueries({ queryKey: driveKeys.unreadActivity() });
}

export function useShares(fileId: string | undefined) {
  return useQuery({
    queryKey: driveKeys.shares(fileId ?? ''),
    enabled: Boolean(fileId),
    queryFn: async () =>
      unwrap<DriveShare[]>(
        await db
          .from('drive_shares')
          .select('id, created_by, created_at, expires_at, revoked_at, download_count')
          .eq('file_id', fileId)
          .order('created_at', { ascending: false }),
      ) ?? [],
  });
}

export function useDriveSearch(q: string) {
  const query = q.trim();
  return useQuery({
    queryKey: driveKeys.search(query),
    enabled: query.length >= 2,
    queryFn: async () => unwrap<DriveSearchHit[]>(await db.rpc('drive_search', { _query: query })) ?? [],
  });
}

// ------------------------------------------------------------------ mutations

/** Refreshes one drive's folders, files, trash and totals. */
export function useRefreshDrive() {
  const queryClient = useQueryClient();
  return (driveId: string) => {
    void queryClient.invalidateQueries({ queryKey: driveKeys.contents(driveId) });
    void queryClient.invalidateQueries({ queryKey: driveKeys.drives() });
    void queryClient.invalidateQueries({ queryKey: ['drive', 'search'] });
  };
}

export function useItemMutations(driveId: string) {
  const refresh = useRefreshDrive();
  const onSettled = () => refresh(driveId);
  const call = async (name: string, args: Record<string, unknown>) => unwrap(await db.rpc(name, args));
  return {
    createFolder: useMutation({
      mutationFn: (v: { parentId: string | null; name: string }) =>
        call('drive_create_folder', { _drive_id: driveId, _parent_id: v.parentId, _name: v.name }),
      onSettled,
    }),
    rename: useMutation({
      mutationFn: (v: { kind: ItemKind; id: string; name: string }) => call('drive_rename', { _kind: v.kind, _id: v.id, _name: v.name }),
      onSettled,
    }),
    move: useMutation({
      mutationFn: (v: { kind: ItemKind; id: string; folderId: string | null }) =>
        call('drive_move', { _kind: v.kind, _id: v.id, _target_folder_id: v.folderId }),
      onSettled,
    }),
    trash: useMutation({
      mutationFn: (v: { kind: ItemKind; id: string }) => call('drive_trash', { _kind: v.kind, _id: v.id }),
      onSettled,
    }),
    restore: useMutation({
      mutationFn: (v: { kind: ItemKind; id: string }) => call('drive_restore', { _kind: v.kind, _id: v.id }),
      onSettled,
    }),
  };
}

export function useShareMutations(fileId: string) {
  const queryClient = useQueryClient();
  const onSettled = () => void queryClient.invalidateQueries({ queryKey: driveKeys.shares(fileId) });
  return {
    create: useMutation({
      mutationFn: async (expiresAt: string | null) =>
        unwrap<string>(await db.rpc('drive_create_share', { _file_id: fileId, _expires_at: expiresAt })),
      onSettled,
    }),
    revoke: useMutation({
      mutationFn: async (shareId: string) => unwrap(await db.rpc('drive_revoke_share', { _share_id: shareId })),
      onSettled,
    }),
  };
}

export function useCreateDrive() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  return useMutation({
    mutationFn: async (v: { name: string; description: string; members: string[]; role: DriveRole }) => {
      // The id is chosen here: access to the row starts after the insert, so the insert can't return it.
      const id = crypto.randomUUID();
      unwrap(await db.from('drives').insert({ id, name: v.name, description: v.description || null, created_by: user!.id }));
      if (v.members.length > 0) {
        unwrap(await db.from('drive_members').insert(v.members.map((user_id) => ({ drive_id: id, user_id, role: v.role }))));
      }
      return id;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: driveKeys.drives() }),
  });
}

export function useDriveMutations(driveId: string) {
  const queryClient = useQueryClient();
  const onSettled = () => {
    void queryClient.invalidateQueries({ queryKey: driveKeys.drives() });
    void queryClient.invalidateQueries({ queryKey: driveKeys.members(driveId) });
  };
  return {
    update: useMutation({
      mutationFn: async (patch: { name?: string; description?: string | null; default_role?: DefaultRole }) =>
        unwrap(await db.from('drives').update(patch).eq('id', driveId)),
      onSettled,
    }),
    remove: useMutation({
      mutationFn: async () => {
        const result: Result<unknown> = await db.from('drives').delete().eq('id', driveId);
        if (result.error?.code === '23001' || result.error?.code === '23503') {
          throw new Error('This drive still has files or folders, including in its trash.');
        }
        unwrap(result);
      },
      onSettled,
    }),
    addMembers: useMutation({
      mutationFn: async (v: { userIds: string[]; role: DriveRole }) =>
        unwrap(await db.from('drive_members').insert(v.userIds.map((user_id) => ({ drive_id: driveId, user_id, role: v.role })))),
      onSettled,
    }),
    setRole: useMutation({
      mutationFn: async (v: { userId: string; role: DriveRole }) =>
        unwrap(await db.from('drive_members').update({ role: v.role }).eq('drive_id', driveId).eq('user_id', v.userId)),
      onSettled,
    }),
    removeMember: useMutation({
      mutationFn: async (userId: string) =>
        unwrap(await db.from('drive_members').delete().eq('drive_id', driveId).eq('user_id', userId)),
      onSettled,
    }),
  };
}

export function useNoteMutations(driveId: string) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const socket = useChatSocket();
  const onSuccess = () => {
    void queryClient.invalidateQueries({ queryKey: driveKeys.notes(driveId) });
    void queryClient.invalidateQueries({ queryKey: ['drive', 'notes-search', driveId] });
    void queryClient.invalidateQueries({ queryKey: driveKeys.unreadActivity() });
    socket?.emit('drive:notes:changed', { driveId });
  };
  return {
    save: useMutation({
      mutationFn: async (v: { id?: string; title: string; body: string; color: NoteColor }) => {
        const values = { title: v.title, body: v.body, color: v.color };
        unwrap(
          v.id
            ? await db.from('drive_notes').update(values).eq('id', v.id).eq('created_by', user!.id).select('id').single()
            : await db.from('drive_notes').insert({ ...values, drive_id: driveId, created_by: user!.id }).select('id').single(),
        );
      },
      onSuccess,
    }),
    remove: useMutation({
      mutationFn: async (id: string) => unwrap(await db.from('drive_notes').delete().eq('id', id).eq('created_by', user!.id).select('id').single()),
      onSuccess,
    }),
  };
}

export function useNoteComments(noteId: string | null) {
  return useQuery({
    queryKey: driveKeys.noteComments(noteId ?? ''),
    enabled: Boolean(noteId),
    queryFn: async () => unwrap<DriveNoteComment[]>(await db.from('drive_note_comments')
      .select('id, note_id, drive_id, author_id, body, created_at, updated_at')
      .eq('note_id', noteId).order('created_at', { ascending: true }).limit(500)) ?? [],
  });
}

export function useNoteCommentMutations(driveId: string, noteId: string) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const socket = useChatSocket();
  const onSuccess = () => {
    void queryClient.invalidateQueries({ queryKey: driveKeys.noteComments(noteId) });
    void queryClient.invalidateQueries({ queryKey: driveKeys.notePreviews(driveId) });
    socket?.emit('drive:notes:changed', { driveId });
  };
  return {
    save: useMutation({
      mutationFn: async ({ id, body }: { id?: string; body: string }) => unwrap(await (id
        ? db.from('drive_note_comments').update({ body }).eq('id', id).eq('author_id', user!.id).select('id').single()
        : db.from('drive_note_comments').insert({ drive_id: driveId, note_id: noteId, author_id: user!.id, body }).select('id').single())),
      onSuccess,
    }),
    remove: useMutation({
      mutationFn: async (id: string) => unwrap(await db.from('drive_note_comments').delete().eq('id', id).eq('author_id', user!.id).select('id').single()),
      onSuccess,
    }),
  };
}

export function useDriveActivity(driveId: string, page: number, enabled: boolean) {
  return useQuery({
    queryKey: driveKeys.activity(driveId, page),
    enabled,
    refetchInterval: 30_000,
    queryFn: async () => unwrap<DriveActivity[]>(await db.from('drive_activity')
      .select('id, drive_id, actor_id, kind, item_id, item_name, created_at')
      .eq('drive_id', driveId).order('created_at', { ascending: false }).order('id', { ascending: false })
      .range(page * 30, page * 30 + 29)) ?? [],
  });
}
