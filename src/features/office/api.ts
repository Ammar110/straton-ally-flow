import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { OfficeError } from './lib';
import type {
  DriveOfficeItem,
  EditClaim,
  EveryoneRole,
  MemberRole,
  OfficeDocument,
  OfficeKind,
  OfficeMember,
  OfficeStatus,
  OfficeVersion,
  OpenedDocument,
} from './types';

// The generated types don't know the office tables until they are regenerated
// after the migration is pushed; keep a narrow untyped handle here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

type Result<T> = { data: T | null; error: { message: string; code?: string } | null };

function unwrap<T>(result: Result<T>): T {
  if (result.error) throw new OfficeError(result.error.message, result.error.code);
  return result.data as T;
}

export const officeKeys = {
  all: () => ['office'] as const,
  list: () => ['office', 'list'] as const,
  members: (id: string) => ['office', 'members', id] as const,
  versions: (id: string) => ['office', 'versions', id] as const,
  inDrive: (driveId: string, folderId: string | null) => ['office', 'drive', driveId, folderId] as const,
};

// ------------------------------------------------------------------ plain calls (also used outside React)

export const officeApi = {
  async list(): Promise<OfficeDocument[]> {
    return unwrap<OfficeDocument[]>(await db.rpc('get_my_office_documents')) ?? [];
  },
  async open(id: string): Promise<OpenedDocument> {
    return unwrap<OpenedDocument>(await db.rpc('office_open', { _id: id }));
  },
  async status(id: string): Promise<OfficeStatus> {
    return unwrap<OfficeStatus>(await db.rpc('office_status', { _id: id }));
  },
  async create(input: { kind: OfficeKind; title: string; driveId?: string | null; folderId?: string | null; content?: unknown }): Promise<string> {
    return unwrap<string>(await db.rpc('office_create', {
      _kind: input.kind,
      _title: input.title,
      _drive_id: input.driveId ?? null,
      _folder_id: input.folderId ?? null,
      _content: input.content ?? null,
    }));
  },
  async claimEdit(id: string): Promise<EditClaim> {
    return unwrap<EditClaim>(await db.rpc('office_claim_edit', { _id: id }));
  },
  async releaseEdit(id: string): Promise<void> {
    unwrap(await db.rpc('office_release_edit', { _id: id }));
  },
  /** Returns the new version. baseVersion null overwrites whatever is saved. */
  async save(id: string, content: unknown, baseVersion: number | null): Promise<number> {
    return unwrap<number>(await db.rpc('office_save', { _id: id, _content: content, _base_version: baseVersion }));
  },
  async rename(id: string, title: string): Promise<void> {
    unwrap(await db.rpc('office_rename', { _id: id, _title: title }));
  },
  async copy(id: string, title: string, versionId?: number | null): Promise<string> {
    return unwrap<string>(await db.rpc('office_copy', { _id: id, _title: title, _version_id: versionId ?? null }));
  },
  async restoreVersion(id: string, versionId: number): Promise<number> {
    return unwrap<number>(await db.rpc('office_restore_version', { _id: id, _version_id: versionId }));
  },
  async setEveryone(id: string, role: EveryoneRole): Promise<void> {
    unwrap(await db.rpc('office_set_everyone', { _id: id, _role: role }));
  },
  async share(id: string, userId: string, role: MemberRole | null): Promise<void> {
    unwrap(await db.rpc('office_share', { _id: id, _user_id: userId, _role: role }));
  },
  async move(id: string, driveId: string | null, folderId: string | null): Promise<void> {
    unwrap(await db.rpc('office_move', { _id: id, _drive_id: driveId, _folder_id: folderId }));
  },
  async trash(id: string): Promise<void> {
    unwrap(await db.rpc('office_trash', { _id: id }));
  },
  async restore(id: string): Promise<void> {
    unwrap(await db.rpc('office_restore', { _id: id }));
  },
  async deleteForever(id: string): Promise<void> {
    unwrap(await db.rpc('office_delete_forever', { _id: id }));
  },
  async members(id: string): Promise<OfficeMember[]> {
    return unwrap<OfficeMember[]>(await db.from('office_document_members').select('user_id, role').eq('document_id', id)) ?? [];
  },
  async versions(id: string): Promise<OfficeVersion[]> {
    return unwrap<OfficeVersion[]>(await db.from('office_document_versions')
      .select('id, version, size_bytes, saved_by, saved_at, created_at')
      .eq('document_id', id)
      .order('created_at', { ascending: false })
      .limit(100)) ?? [];
  },
  async inDrive(driveId: string, folderId: string | null): Promise<DriveOfficeItem[]> {
    let query = db.from('office_documents')
      .select('id, kind, title, updated_at, size_bytes')
      .eq('drive_id', driveId)
      .is('deleted_at', null)
      .order('title');
    query = folderId ? query.eq('folder_id', folderId) : query.is('folder_id', null);
    const result = await query;
    // Older databases without the office tables: Drive keeps working, just without documents.
    if (result.error && ['42P01', 'PGRST205'].includes(result.error.code)) return [];
    return unwrap<DriveOfficeItem[]>(result) ?? [];
  },
};

// ------------------------------------------------------------------ hooks

export function useOfficeDocuments() {
  return useQuery({ queryKey: officeKeys.list(), queryFn: officeApi.list, staleTime: 15_000 });
}

export function useOfficeMembers(id: string, enabled = true) {
  return useQuery({ queryKey: officeKeys.members(id), queryFn: () => officeApi.members(id), enabled });
}

export function useOfficeVersions(id: string, enabled = true) {
  return useQuery({ queryKey: officeKeys.versions(id), queryFn: () => officeApi.versions(id), enabled });
}

export function useDriveOfficeItems(driveId: string | undefined, folderId: string | null) {
  return useQuery({
    queryKey: officeKeys.inDrive(driveId ?? '', folderId),
    queryFn: () => officeApi.inDrive(driveId!, folderId),
    enabled: Boolean(driveId),
    staleTime: 15_000,
  });
}

/** Wraps an officeApi call in a mutation that refreshes every Office list afterwards. */
export function useOfficeMutation<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: officeKeys.all() }),
  });
}
