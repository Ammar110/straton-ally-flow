export type DriveRole = 'viewer' | 'editor' | 'manager';
export type DefaultRole = 'none' | 'viewer' | 'editor';
export type ItemKind = 'file' | 'folder';

export interface Drive {
  id: string;
  name: string;
  description: string | null;
  is_company: boolean;
  default_role: DefaultRole;
  my_role: DriveRole | null;
  file_count: number;
  size_bytes: number;
  updated_at: string;
  department_id: string | null;
  password_scope: 'open' | 'edit' | null;
  locked: boolean;
  unlocked_until: string | null;
}

export interface DriveFolder {
  id: string;
  drive_id: string;
  parent_id: string | null;
  name: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface DriveFile {
  id: string;
  drive_id: string;
  folder_id: string | null;
  name: string;
  size_bytes: number;
  mime_type: string | null;
  uploaded_by: string | null;
  uploaded_by_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface TrashItem {
  kind: ItemKind;
  id: string;
  name: string;
  size_bytes: number | null;
  mime_type: string | null;
  deleted_at: string;
  deleted_by: string | null;
}

export interface DriveMember {
  user_id: string;
  role: DriveRole;
}

export interface DriveShare {
  id: string;
  created_by: string | null;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  download_count: number;
}

export type NoteColor = 'yellow' | 'blue' | 'green' | 'pink' | 'violet';

export interface DriveNote {
  id: string;
  drive_id: string;
  title: string;
  body: string;
  color: NoteColor;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface DriveSearchHit {
  kind: ItemKind;
  id: string;
  drive_id: string;
  parent_id: string | null;
  name: string;
  size_bytes: number | null;
  mime_type: string | null;
  created_at: string;
}

export interface DriveStatus {
  enabled: boolean;
  connected: boolean;
  maxFileBytes: number;
  chunkBytes: number;
}

export interface LegacyImportResult {
  scanned: number;
  found: number;
  added: number;
  alreadyImported: number;
  truncated: boolean;
}
