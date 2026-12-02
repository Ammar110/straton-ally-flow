import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenedDocument } from '@/features/office/types';
import type { UniverHostHandle } from '@/features/office/univer/UniverHost';

const api = vi.hoisted(() => ({
  open: vi.fn(),
  status: vi.fn(),
  claimEdit: vi.fn(),
  releaseEdit: vi.fn(),
  save: vi.fn(),
}));

vi.mock('@/features/office/api', () => ({
  officeApi: api,
  officeKeys: { list: () => ['office', 'list'] },
}));

import { useOfficeSession } from '@/features/office/useOfficeSession';
import { AUTOSAVE_DELAY_MS, LEASE_RENEW_MS, OfficeError, STATUS_POLL_MS } from '@/features/office/lib';

const ME = 'me';
const OTHER = 'other';

function doc(overrides: Partial<OpenedDocument> = {}): OpenedDocument {
  return {
    id: 'd1',
    kind: 'sheet',
    title: 'Budget',
    owner_id: ME,
    drive_id: null,
    drive_name: null,
    folder_id: null,
    everyone_role: 'none',
    version: 1,
    size_bytes: 10,
    updated_at: '2026-12-01T10:00:00Z',
    updated_by: ME,
    my_role: 'owner',
    editor_id: null,
    content: { cells: 'v1' },
    ...overrides,
  } as OpenedDocument;
}

/** A stand-in for the Univer editor: its snapshot is whatever the test sets. */
function fakeEditor(initial: Record<string, unknown>) {
  let current = initial;
  const handle: UniverHostHandle = {
    snapshot: () => current,
    formulas: () => ({}),
    activeSheet: () => null,
  };
  return { handle, set: (next: Record<string, unknown>) => { current = next; } };
}

function setup(d: OpenedDocument, readOnlyDevice = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useOfficeSession({ doc: d, readOnlyDevice, myId: ME }), { wrapper });
}

/** Lets pending promises settle while fake timers are on. */
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

async function ready(result: { current: ReturnType<typeof useOfficeSession> }, editor: ReturnType<typeof fakeEditor>) {
  act(() => result.current.onEditorReady(editor.handle));
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.values(api).forEach((fn) => fn.mockReset());
  api.claimEdit.mockResolvedValue({ granted: true, editor_id: ME, version: 1 });
  api.releaseEdit.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useOfficeSession', () => {
  it('autosaves a change after the pause, against the version it loaded', async () => {
    api.save.mockResolvedValueOnce(2).mockResolvedValueOnce(3);
    const { result } = setup(doc());
    expect(result.current.mode).toBe('editing');
    const editor = fakeEditor({ cells: 'v1' });
    await ready(result, editor);

    editor.set({ cells: 'v2' });
    act(() => result.current.markDirty());
    expect(result.current.saveState).toBe('pending');
    expect(api.save).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS); });
    expect(api.save).toHaveBeenCalledWith('d1', { cells: 'v2' }, 1);
    expect(result.current.saveState).toBe('saved');

    // The next save builds on the version the first one returned.
    editor.set({ cells: 'v3' });
    act(() => result.current.markDirty());
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS); });
    expect(api.save).toHaveBeenLastCalledWith('d1', { cells: 'v3' }, 2);
  });

  it('does not save when nothing actually changed', async () => {
    const { result } = setup(doc());
    const editor = fakeEditor({ cells: 'v1' });
    await ready(result, editor);
    act(() => result.current.markDirty());
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS); });
    expect(api.save).not.toHaveBeenCalled();
    expect(result.current.saveState).toBe('saved');
  });

  it('reports a conflict, and "keep mine" overwrites without a base version', async () => {
    api.save.mockRejectedValueOnce(new OfficeError('Someone saved first', '40001')).mockResolvedValueOnce(5);
    const { result } = setup(doc());
    const editor = fakeEditor({ cells: 'v1' });
    await ready(result, editor);

    editor.set({ cells: 'mine' });
    act(() => result.current.markDirty());
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS); });
    expect(result.current.saveState).toBe('conflict');

    // Further typing doesn't autosave over the other version.
    act(() => result.current.markDirty());
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2); });
    expect(api.save).toHaveBeenCalledTimes(1);

    await act(async () => { await result.current.keepMine(); });
    expect(api.save).toHaveBeenLastCalledWith('d1', { cells: 'mine' }, null);
    expect(result.current.saveState).toBe('saved');
  });

  it('"discard mine" reloads what is saved and rebuilds the editor', async () => {
    api.save.mockRejectedValueOnce(new OfficeError('Someone saved first', '40001'));
    api.open.mockResolvedValue(doc({ version: 4, content: { cells: 'theirs' } }));
    const { result } = setup(doc());
    const editor = fakeEditor({ cells: 'v1' });
    await ready(result, editor);
    editor.set({ cells: 'mine' });
    act(() => result.current.markDirty());
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS); });

    const key = result.current.loaded.key;
    await act(async () => { await result.current.discardMine(); });
    expect(result.current.loaded).toMatchObject({ content: { cells: 'theirs' }, version: 4 });
    expect(result.current.loaded.key).toBe(key + 1);
    expect(result.current.saveState).toBe('saved');
    expect(result.current.mode).toBe('editing');
  });

  it('marks the edit as lost when the lease was taken over', async () => {
    api.save.mockRejectedValueOnce(new OfficeError('Someone else is editing', '55P03'));
    const { result } = setup(doc());
    const editor = fakeEditor({ cells: 'v1' });
    await ready(result, editor);
    editor.set({ cells: 'v2' });
    act(() => result.current.markDirty());
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS); });
    expect(result.current.saveState).toBe('lost');
  });

  it('shows a plain save error for anything else, and keeps the change', async () => {
    api.save.mockRejectedValueOnce(new OfficeError('network down')).mockResolvedValueOnce(2);
    const { result } = setup(doc());
    const editor = fakeEditor({ cells: 'v1' });
    await ready(result, editor);
    editor.set({ cells: 'v2' });
    act(() => result.current.markDirty());
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS); });
    expect(result.current.saveState).toBe('error');
    expect(result.current.error).toBe('network down');

    await act(async () => { await result.current.saveNow(); });
    expect(api.save).toHaveBeenLastCalledWith('d1', { cells: 'v2' }, 1);
    expect(result.current.saveState).toBe('saved');
  });

  it('renews the lease while editing', async () => {
    setup(doc());
    await flush();
    expect(api.claimEdit).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(LEASE_RENEW_MS); });
    expect(api.claimEdit).toHaveBeenCalledTimes(2);
  });

  it('switches to watching when the lease could not be renewed and nothing is unsaved', async () => {
    api.claimEdit.mockResolvedValue({ granted: false, editor_id: OTHER, version: 1 });
    const { result } = setup(doc());
    await flush();
    expect(result.current.mode).toBe('watching');
    expect(result.current.editorId).toBe(OTHER);
  });

  it('saves what is left and hands the lease back when the page closes', async () => {
    api.save.mockResolvedValue(2);
    const { result, unmount } = setup(doc());
    const editor = fakeEditor({ cells: 'v1' });
    await ready(result, editor);
    editor.set({ cells: 'last words' });
    act(() => result.current.markDirty());

    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(api.save).toHaveBeenCalledWith('d1', { cells: 'last words' }, 1);
    expect(api.releaseEdit).toHaveBeenCalledWith('d1');
    expect(api.save.mock.invocationCallOrder[0]).toBeLessThan(api.releaseEdit.mock.invocationCallOrder[0]);
  });

  it('opens read-only for viewers and phones, never claiming or saving', async () => {
    const viewer = setup(doc({ my_role: 'viewer', owner_id: OTHER }));
    expect(viewer.result.current.mode).toBe('viewing');
    expect(viewer.result.current.mayEdit).toBe(false);

    const phone = setup(doc(), true);
    expect(phone.result.current.mode).toBe('viewing');

    act(() => viewer.result.current.markDirty());
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS); });
    expect(api.claimEdit).not.toHaveBeenCalled();
    expect(api.save).not.toHaveBeenCalled();
    viewer.unmount();
    phone.unmount();
    expect(api.releaseEdit).not.toHaveBeenCalled();
  });

  it('watches while someone else edits, follows their saves, and can take over once they leave', async () => {
    api.status.mockResolvedValueOnce({ version: 2, editor_id: OTHER, title: 'Budget', updated_at: '', updated_by: OTHER, deleted: false, my_role: 'editor' });
    api.open.mockResolvedValueOnce(doc({ version: 2, editor_id: OTHER, content: { cells: 'their edit' } }));
    const { result } = setup(doc({ my_role: 'editor', owner_id: OTHER, editor_id: OTHER }));
    expect(result.current.mode).toBe('watching');
    expect(api.claimEdit).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(STATUS_POLL_MS); });
    expect(result.current.loaded).toMatchObject({ content: { cells: 'their edit' }, version: 2 });

    api.status.mockResolvedValueOnce({ version: 2, editor_id: null, title: 'Budget', updated_at: '', updated_by: OTHER, deleted: false, my_role: 'editor' });
    await act(async () => { await vi.advanceTimersByTimeAsync(STATUS_POLL_MS); });
    expect(result.current.editorId).toBeNull();

    api.claimEdit.mockResolvedValue({ granted: true, editor_id: ME, version: 2 });
    await act(async () => { await result.current.startEditing(); });
    expect(result.current.mode).toBe('editing');
  });

  it('stops editing when the window narrows to phone width, saving first and handing the lease back', async () => {
    api.save.mockResolvedValue(2);
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result, rerender } = renderHook(({ phone }) => useOfficeSession({ doc: doc(), readOnlyDevice: phone, myId: ME }), { wrapper, initialProps: { phone: false } });
    const editor = fakeEditor({ cells: 'v1' });
    await ready(result, editor);
    editor.set({ cells: 'typed on a laptop' });
    act(() => result.current.markDirty());

    rerender({ phone: true });
    await flush();
    expect(api.save).toHaveBeenCalledWith('d1', { cells: 'typed on a laptop' }, 1);
    expect(api.releaseEdit).toHaveBeenCalledWith('d1');
    expect(result.current.mode).toBe('viewing');

    rerender({ phone: false });
    expect(result.current.mode).toBe('watching');
  });

  it('stays watching if someone else grabbed the document first', async () => {
    api.claimEdit.mockResolvedValue({ granted: false, editor_id: OTHER, version: 1 });
    const { result } = setup(doc({ my_role: 'editor', owner_id: OTHER, editor_id: OTHER }));
    let granted = true;
    await act(async () => { granted = await result.current.startEditing(); });
    expect(granted).toBe(false);
    expect(result.current.mode).toBe('watching');
  });
});
