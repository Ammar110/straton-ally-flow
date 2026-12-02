// Pure logic for moving files from Supabase Storage to the drive's storage.

const DRIVE_PATH = /\/drive\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IMAGE_BY_EXTENSION = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' };

export const BUCKETS = ['chat-files', 'project-files', 'work-chat-attachments', 'work-task-attachments', 'avatars', 'managepay-company-logos'];

/** The object path inside a public bucket URL of this Supabase project, or null for any other URL. */
export function publicObjectPath(url, supabaseUrl, bucket) {
  const prefix = `${String(supabaseUrl).replace(/\/+$/, '')}/storage/v1/object/public/${bucket}/`;
  if (typeof url !== 'string' || !url.startsWith(prefix)) return null;
  const rest = url.slice(prefix.length).split(/[?#]/)[0];
  try {
    return decodeURIComponent(rest) || null;
  } catch {
    return null;
  }
}

const isOld = (path) => typeof path === 'string' && path !== '' && !DRIVE_PATH.test(path);

/**
 * What has to move. Every item says where the file is now and which row to
 * update. Files of deleted chat messages are left out: they are not worth moving.
 */
export function planMove({ supabaseUrl, messageAttachments, deletedMessages, taskAttachments, workTaskAttachments, workMessages, profiles, companies }) {
  const items = [];
  const seen = new Set();
  // Companies can share a logo: one copy, and the script updates every company that uses it.
  const add = (item) => {
    const source = `${item.bucket}/${item.path}`;
    if (seen.has(source)) return;
    seen.add(source);
    items.push({ ...item, source });
  };

  for (const a of messageAttachments) {
    if (!isOld(a.storage_path) || deletedMessages.has(a.message_id)) continue;
    add({ kind: 'chat', bucket: 'chat-files', path: a.storage_path, scope: a.channel_id, owner: a.uploader_id, name: a.file_name, mime: a.mime_type, row: { table: 'message_attachments', id: a.id, column: 'storage_path' } });
  }
  for (const a of taskAttachments) {
    if (!isOld(a.storage_path)) continue;
    add({ kind: 'task', bucket: 'project-files', path: a.storage_path, scope: a.project_id, owner: a.uploader_id, name: a.file_name, mime: a.mime_type, row: { table: 'task_attachments', id: a.id, column: 'storage_path' } });
  }
  for (const a of workTaskAttachments) {
    if (!isOld(a.path)) continue;
    add({ kind: 'work_task', bucket: 'work-task-attachments', path: a.path, scope: a.task_id, owner: a.user_id, name: a.name, mime: a.type, row: { table: 'work_task_attachments', id: a.id, column: 'path' } });
  }
  for (const m of workMessages) {
    for (const a of Array.isArray(m.attachments) ? m.attachments : []) {
      if (!isOld(a?.path)) continue;
      add({ kind: 'work_chat', bucket: 'work-chat-attachments', path: a.path, scope: m.room_id, owner: m.user_id, name: a.name, mime: a.type, row: { table: 'work_chat_messages', id: m.id, json: true } });
    }
  }
  for (const p of profiles) {
    const path = publicObjectPath(p.avatar_url, supabaseUrl, 'avatars');
    if (path) add({ kind: 'avatar', bucket: 'avatars', path, scope: p.id, owner: p.id, name: path.split('/').pop(), mime: imageType(path), row: { table: 'profiles', id: p.id, column: 'avatar_url', url: p.avatar_url } });
  }
  for (const c of companies) {
    const path = publicObjectPath(c.logo_url, supabaseUrl, 'managepay-company-logos');
    if (path) add({ kind: 'logo', bucket: 'managepay-company-logos', path, scope: c.created_by ?? c.id, owner: c.created_by ?? null, name: path.split('/').pop(), mime: imageType(path), row: { table: 'managepay_companies', id: c.id, column: 'logo_url', url: c.logo_url } });
  }
  return items;
}

export function imageType(path) {
  return IMAGE_BY_EXTENSION[String(path).split('.').pop()?.toLowerCase()] ?? null;
}

/** Replaces one logo URL everywhere in an invoice's saved company details. Returns null when nothing changed. */
export function replaceInvoiceLogo(metadata, oldUrl, newUrl) {
  const company = metadata?.company;
  if (!company || (company.logoUrl !== oldUrl && company.logo_url !== oldUrl)) return null;
  return {
    ...metadata,
    company: {
      ...company,
      ...(company.logoUrl === oldUrl ? { logoUrl: newUrl } : {}),
      ...(company.logo_url === oldUrl ? { logo_url: newUrl } : {}),
    },
  };
}
