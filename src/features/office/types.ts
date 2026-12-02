export type OfficeKind = 'doc' | 'sheet';
export type OfficeRole = 'owner' | 'manager' | 'editor' | 'viewer';
export type EveryoneRole = 'none' | 'viewer' | 'editor';
export type MemberRole = 'viewer' | 'editor';

/** One row of get_my_office_documents(). */
export interface OfficeDocument {
  id: string;
  kind: OfficeKind;
  title: string;
  owner_id: string | null;
  drive_id: string | null;
  drive_name: string | null;
  folder_id: string | null;
  everyone_role: EveryoneRole;
  my_role: OfficeRole;
  shared: boolean;
  version: number;
  size_bytes: number;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
  deleted_at: string | null;
  last_opened_at: string | null;
}

/** What office_open() returns: the document, its JSON snapshot and the caller's role. */
export interface OpenedDocument {
  id: string;
  kind: OfficeKind;
  title: string;
  owner_id: string | null;
  drive_id: string | null;
  drive_name: string | null;
  folder_id: string | null;
  everyone_role: EveryoneRole;
  version: number;
  size_bytes: number;
  updated_at: string;
  updated_by: string | null;
  my_role: OfficeRole;
  /** Who holds the edit lease right now, if anyone. */
  editor_id: string | null;
  content: Record<string, unknown>;
}

export interface OfficeStatus {
  version: number;
  title: string;
  updated_at: string;
  updated_by: string | null;
  deleted: boolean;
  my_role: OfficeRole;
  editor_id: string | null;
}

export interface EditClaim {
  granted: boolean;
  editor_id: string | null;
  version: number;
}

export interface OfficeMember {
  user_id: string;
  role: MemberRole;
}

export interface OfficeVersion {
  id: number;
  version: number;
  size_bytes: number;
  saved_by: string | null;
  saved_at: string;
  created_at: string;
}

/** Drive documents shown inside a Drive folder. */
export interface DriveOfficeItem {
  id: string;
  kind: OfficeKind;
  title: string;
  updated_at: string;
  size_bytes: number;
}
