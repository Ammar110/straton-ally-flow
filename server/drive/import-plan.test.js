// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkFile, cleanName, legacyFileFromMessage, parseOldDate, parseUserMap, planImport } from './import-plan.js';

describe('import helpers', () => {
  it('makes names acceptable', () => {
    expect(cleanName(' a/b\\c\n.pdf ')).toBe('a_b_c_.pdf');
    expect([cleanName(''), cleanName('..'), cleanName(null)]).toEqual(['Untitled', 'Untitled', 'Untitled']);
    const long = cleanName(`${'é'.repeat(400)}.pdf`);
    expect([...long]).toHaveLength(255);
    expect(long.endsWith('.pdf')).toBe(true);
  });
  it('reads old timestamps as UTC', () => {
    expect(parseOldDate('2026-06-01T10:00:00.123456')).toBe('2026-06-01T10:00:00.123Z');
    expect(parseOldDate('2026-06-01T10:00:00+05:00')).toBe('2026-06-01T05:00:00.000Z');
    expect(parseOldDate(null)).toBe('1970-01-01T00:00:00.000Z');
  });
  it('reads the user map', () => {
    expect([...parseUserMap('username,email\r\nAli , Ali@X.com\n\nbad\n')]).toEqual([['ali', 'ali@x.com']]);
  });
});

describe('planImport', () => {
  const [a, b, c, x, y] = Array.from({ length: 5 }, () => randomUUID());
  const folder = (id, parent_id, name = 'n') => ({ id, parent_id, name, created_at: '2026-01-01T00:00:00' });
  const file = (over) => ({ id: randomUUID(), telegram_message_id: 1, name: 'f.pdf', size: 5, folder_id: null, created_at: '2026-01-01T00:00:00', ...over });
  const plan = (over) => planImport({ users: [], folders: [], files: [], notes: [], ...over });

  it('puts parents before children', () => {
    const ids = plan({ folders: [folder(c, b), folder(b, a), folder(a, null)] }).folders.map((f) => f.id);
    expect(ids).toEqual([a, b, c]);
  });
  it('rescues orphans and breaks loops without losing a folder', () => {
    const result = plan({ folders: [folder(a, randomUUID()), folder(x, y), folder(y, x)] });
    expect(result.folders).toHaveLength(3);
    const placed = new Set([null]);
    for (const f of result.folders) {
      expect(placed.has(f.parent_id)).toBe(true);
      placed.add(f.id);
    }
    expect(result.problems).toHaveLength(2);
  });
  it('keeps files whose folder is gone and skips unusable ones', () => {
    const result = plan({
      files: [file({ folder_id: randomUUID() }), file({ telegram_message_id: 1 }), file({ telegram_message_id: null }), file({ id: 'x', telegram_message_id: 9 }), file({ telegram_message_id: 2, folder_id: '' })],
    });
    expect(result.files.map((f) => [f.message_id, f.folder_id])).toEqual([[1, null], [2, null]]);
    expect(result.problems).toHaveLength(4);
  });
  it('warns about several owners', () => {
    expect(plan({ users: [{ is_authorized: 1 }, { is_authorized: 1 }, { is_authorized: 0 }] }).problems[0]).toMatch(/^2 Telegram accounts/);
  });
  it('cleans notes', () => {
    const [n] = plan({ notes: [{ id: a, title: ' ', body: 'x'.repeat(5000), color: 'red', created_by: null, created_at: '2026-01-01T00:00:00' }] }).notes;
    expect(n).toMatchObject({ title: 'Untitled note', color: 'yellow', author: 'Owner', updated_at: '2026-01-01T00:00:00.000Z' });
    expect(n.body).toHaveLength(4000);
  });
});

describe('checkFile', () => {
  const file = { original_name: 'a.pdf', size: 5, mime_type: 'application/pdf' };
  it('accepts only the same file', () => {
    expect(checkFile(file, { location: { size: 5 }, caption: 'a.pdf' })).toEqual({ ok: true, size: 5, mime_type: 'application/pdf', compressed: false });
    expect(checkFile(file, null).ok).toBe(false);
    expect(checkFile(file, { location: null, caption: 'a.pdf' }).ok).toBe(false);
    expect(checkFile(file, { location: { size: 6 }, caption: 'a.pdf' }).reason).toMatch('size differs');
    expect(checkFile(file, { location: { size: 5 }, caption: 'private.pdf' }).reason).toMatch('different file');
  });
  it('accepts compressed images with their real size', () => {
    expect(checkFile(file, { location: { size: 3, compressedPhoto: true }, caption: 'a.pdf' })).toMatchObject({ ok: true, size: 3, mime_type: 'image/jpeg', compressed: true });
  });
});

describe('legacy Saved Messages discovery', () => {
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const message = { messageId: 42, caption: 'report.pdf', storedName: `${id}_report.pdf`, size: 123, mimeType: 'application/pdf', createdAt: '2026-01-01T00:00:00Z' };

  it('recognizes direct and chunked uploads from the old app', () => {
    expect(legacyFileFromMessage(message)).toMatchObject({ name: 'report.pdf', size: 123, message_id: 42, uploaded_by: 'Old drive' });
    expect(legacyFileFromMessage({ ...message, messageId: 43, storedName: `chunked_${id}.part` })).toMatchObject({ name: 'report.pdf', message_id: 43 });
  });

  it('does not sweep unrelated Saved Messages', () => {
    expect(legacyFileFromMessage({ ...message, storedName: 'report.pdf' })).toBeNull();
    expect(legacyFileFromMessage({ ...message, storedName: `${id}_private.pdf` })).toBeNull();
    expect(legacyFileFromMessage({ ...message, caption: '' })).toBeNull();
  });
});
