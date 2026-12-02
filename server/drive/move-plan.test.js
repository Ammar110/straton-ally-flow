// @vitest-environment node
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readBytes, storeBytes } from './ingest.js';
import { planMove, publicObjectPath, replaceInvoiceLogo } from './move-plan.js';

const URL_ = 'https://abc.supabase.co';
const moved = `${randomUUID()}/drive/${randomUUID()}`;
const none = { supabaseUrl: URL_, deletedMessages: new Set(), messageAttachments: [], taskAttachments: [], workTaskAttachments: [], workMessages: [], profiles: [], companies: [] };

describe('publicObjectPath', () => {
  it('only accepts this project and bucket', () => {
    expect(publicObjectPath(`${URL_}/storage/v1/object/public/avatars/u/1%20a.jpg?t=1`, URL_, 'avatars')).toBe('u/1 a.jpg');
    for (const url of ['https://evil.co/storage/v1/object/public/avatars/x', `${URL_}/storage/v1/object/public/other/x`, '/api/drive/public/x', null, '']) {
      expect(publicObjectPath(url, URL_, 'avatars')).toBeNull();
    }
  });
});

describe('planMove', () => {
  it('moves every kind and skips what is moved, deleted or external', () => {
    const items = planMove({
      ...none,
      deletedMessages: new Set(['gone']),
      messageAttachments: [
        { id: '1', message_id: 'm', channel_id: 'c', uploader_id: 'u', storage_path: 'c/x/a.pdf', file_name: 'a.pdf', mime_type: 'application/pdf' },
        { id: '2', message_id: 'gone', storage_path: 'c/x/b.pdf' },
        { id: '3', message_id: 'm', storage_path: moved },
      ],
      taskAttachments: [{ id: '4', project_id: 'p', uploader_id: 'u', storage_path: 'p/t/x/c.pdf', file_name: 'c.pdf' }],
      workTaskAttachments: [{ id: '5', task_id: 't', user_id: 'u', path: 't/d.pdf', name: 'd.pdf' }],
      workMessages: [{ id: '6', room_id: 'r', user_id: 'u', attachments: [{ path: 'r/e.pdf', name: 'e.pdf' }, { path: moved }, null] }, { id: '7', attachments: null }],
      profiles: [
        { id: 'u', avatar_url: `${URL_}/storage/v1/object/public/avatars/u/1.jpg` },
        { id: 'v', avatar_url: 'https://gravatar.com/x.jpg' },
        { id: 'w', avatar_url: null },
      ],
      companies: [{ id: 'k', created_by: 'u', logo_url: `${URL_}/storage/v1/object/public/managepay-company-logos/k/l.svg` }],
    });
    expect(items.map((i) => [i.kind, i.source, i.scope])).toEqual([
      ['chat', 'chat-files/c/x/a.pdf', 'c'],
      ['task', 'project-files/p/t/x/c.pdf', 'p'],
      ['work_task', 'work-task-attachments/t/d.pdf', 't'],
      ['work_chat', 'work-chat-attachments/r/e.pdf', 'r'],
      ['avatar', 'avatars/u/1.jpg', 'u'],
      ['logo', 'managepay-company-logos/k/l.svg', 'u'],
    ]);
    expect(items[5].mime).toBe('image/svg+xml');
  });
});

describe('shared originals', () => {
  it('are copied once', () => {
    const logo_url = `${URL_}/storage/v1/object/public/managepay-company-logos/k/l.png`;
    expect(planMove({ ...none, companies: [{ id: 'a', created_by: 'u', logo_url }, { id: 'b', created_by: 'u', logo_url }] })).toHaveLength(1);
  });
});

describe('replaceInvoiceLogo', () => {
  it('changes only the matching logo', () => {
    expect(replaceInvoiceLogo({ a: 1, company: { id: 'k', logoUrl: 'old', logo_url: 'other' } }, 'old', 'new')).toEqual({ a: 1, company: { id: 'k', logoUrl: 'new', logo_url: 'other' } });
    for (const m of [null, {}, { company: null }, { company: { logoUrl: 'x' } }]) expect(replaceInvoiceLogo(m, 'old', 'new')).toBeNull();
  });
});

describe('storeBytes and readBytes', () => {
  it('round-trips encrypted, across several parts', async () => {
    const parts = new Map();
    let stored;
    const telegram = {
      sendPart: async ({ part, bytes }) => void parts.set(part, Buffer.from(bytes)),
      sendDocument: async ({ totalParts }) => {
        stored = Buffer.concat(Array.from({ length: totalParts }, (_, i) => parts.get(i)));
        return 7;
      },
      locate: async (_, id) => (id === 7 ? { size: stored.length } : null),
      async *read({ start, end }) {
        for (let i = start; i <= end; i += 99_999) yield stored.subarray(i, Math.min(i + 99_999, end + 1));
      },
    };
    const encryptionKey = randomBytes(32);
    const bytes = randomBytes(1_200_000);
    const { messageId, wrappedKey } = await storeBytes({ telegram, encryptionKey, bytes, caption: 'x' });
    expect(parts.size).toBe(3);
    expect(stored.equals(bytes)).toBe(false);
    expect((await readBytes({ telegram, encryptionKey, messageId, wrappedKey })).equals(bytes)).toBe(true);
    expect(await readBytes({ telegram, encryptionKey, messageId: 8, wrappedKey })).toBeNull();
  });
});
