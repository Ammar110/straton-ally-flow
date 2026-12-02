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
  const find = (over) => legacyFileFromMessage({ ...message, ...over });

  it('recognizes direct and chunked uploads from the old app', () => {
    expect(find()).toMatchObject({ name: 'report.pdf', size: 123, message_id: 42, uploaded_by: 'Old drive', mime_type: 'application/pdf' });
    for (const name of [`chunked_${id}.part`, 'chunked_1717000000000-0.8412345.part', 'chunked_1717000000000-1.2e-7.part']) {
      expect(find({ storedName: name, mimeType: 'application/octet-stream' }), name).toMatchObject({ name: 'report.pdf', mime_type: null });
    }
    expect(find({ storedName: `${id}_clip.mp4`, caption: 'clip.mp4', mimeType: 'video/mp4' })).toMatchObject({ name: 'clip.mp4', mime_type: 'video/mp4' });
  });
  it('takes the real name when the caption lost its Markdown marks', () => {
    expect(find({ storedName: `${id}_my__final__v2.pdf`, caption: 'myfinalv2.pdf' }).name).toBe('my__final__v2.pdf');
    expect(find({ storedName: `${id}_a**b**.txt`, caption: 'ab.txt' }).name).toBe('a**b**.txt');
  });
  it('recognizes photos by their caption only, and gives them one id', () => {
    const photo = { photo: true, storedName: null, mimeType: null };
    expect(find({ ...photo, caption: 'holiday.JPG' })).toMatchObject({ name: 'holiday.JPG', mime_type: 'image/jpeg' });
    expect(find({ ...photo, caption: 'holiday.JPG' }).id).toBe(find({ ...photo, caption: 'holiday.JPG' }).id);
    for (const caption of ['', 'my holiday', 'report.pdf', 'two\nlines.jpg']) expect(find({ ...photo, caption })).toBeNull();
  });
  it('does not sweep unrelated Saved Messages', () => {
    for (const over of [
      { storedName: 'report.pdf' }, { storedName: `${id}_private.pdf` }, { caption: '' }, { storedName: `${id}.bin`, caption: id }, { caption: 'see' },
      { storedName: 'chunked_1.part' }, { storedName: 'chunked_abc.part' }, { storedName: null }, { forwarded: true }, { size: 0 }, { size: NaN }, { messageId: 0 },
    ]) expect(find(over), JSON.stringify(over)).toBeNull();
  });
  it('accepts captions that lost marks for files in the old database too, but not other files', () => {
    const file = { original_name: 'my__final__v2.pdf', size: 5 };
    const location = { size: 5, compressedPhoto: false };
    expect(checkFile(file, { location, caption: 'myfinalv2.pdf' }).ok).toBe(true);
    expect(checkFile(file, { location, caption: 'shown differently', storedName: `${id}_my__final__v2.pdf` }).ok).toBe(true);
    for (const caption of ['other.pdf', '', 'm']) expect(checkFile(file, { location, caption }).ok, caption).toBe(false);
  });
});
