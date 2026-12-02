import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelSummary, DirectoryPerson } from '@/features/chat/types';

// Uploads that finish (or fail) when the test says so.
const uploads = vi.hoisted(() => ({ calls: [] as { name: string; resolve: (path: string) => void; reject: (e: Error) => void; signal?: AbortSignal }[] }));
vi.mock('@/features/chat/uploadChatFile', () => ({
  uploadChatFile: (_channelId: string, file: File, onProgress?: (p: number) => void, signal?: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      onProgress?.(40);
      uploads.calls.push({ name: file.name, resolve, reject, signal });
    }),
}));

const state = vi.hoisted(() => ({
  channels: [] as ChannelSummary[],
  people: [] as DirectoryPerson[],
  activities: [] as unknown[],
  openDm: vi.fn(),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me', accessRole: 'admin' } }) }));
vi.mock('@/features/chat/useChatSocket', () => ({ useChatActivities: () => state.activities }));
vi.mock('@/features/chat/api', () => ({
  useMyChannels: () => ({ data: state.channels, isLoading: false }),
  useDirectory: () => ({
    people: state.people,
    byId: new Map(state.people.map((p) => [p.user_id, p])),
    isLoading: false,
  }),
  useOpenDm: () => ({ mutateAsync: state.openDm, isPending: false }),
  useUpdateMembership: () => ({ mutate: vi.fn() }),
  useSetChatHidden: () => ({ mutate: vi.fn() }),
  useScheduledMessages: () => ({ data: [], isLoading: false, refetch: vi.fn() }),
  useScheduleMessage: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCancelScheduledMessage: () => ({ mutate: vi.fn(), isPending: false }),
  useAddMembers: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useBrowseChannels: () => ({ data: [], isLoading: false }),
  useCreateChannel: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteChannel: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useJoinChannel: () => ({ mutate: vi.fn() }),
  useMessageSearch: () => ({ data: [], isFetching: false }),
  useRenameChannel: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

const outbox = await import('@/features/chat/chat-outbox');
const { Composer } = await import('@/features/chat/components/Composer');
const { PeoplePicker } = await import('@/features/chat/components/dialogs');
const { default: ChatSidebar } = await import('@/features/chat/components/ChatSidebar');
const { channelLabel, isReadOnlyDm } = await import('@/features/chat/format');

const person = (id: string, name: string, department?: [string, string]): DirectoryPerson => ({
  user_id: id, full_name: name, email: `${id}@example.com`, avatar_url: null, designation: null, status: 'active',
  department_id: department?.[0] ?? null, department: department?.[1] ?? null,
});
const flush = () => act(() => new Promise((r) => setTimeout(r, 20)));

beforeEach(() => {
  uploads.calls = [];
  outbox.resetOutbox();
  state.channels = [];
  state.people = [];
  state.activities = [];
});
afterEach(() => vi.useRealTimers());

describe('files on their way', () => {
  it('a message waits for its files without holding up the others, and can be tried again', async () => {
    const file = new File(['x'], 'plan.pdf', { type: 'application/pdf' });
    const upload = outbox.startUpload('c1', file);
    expect(uploads.calls.map((c) => c.name)).toEqual(['plan.pdf']);
    const deliver = vi.fn().mockResolvedValue(undefined);
    outbox.queueMessage({ channelId: 'c1', parentId: null, userId: 'me', body: 'See attached', mentions: [], uploads: [upload] }, deliver);
    await flush();
    expect(deliver).not.toHaveBeenCalled();
    expect(outbox.pendingCount()).toBe(1);

    uploads.calls[0].reject(new Error('Network lost'));
    await flush();
    const [item] = (() => { let seen: ReturnType<typeof outbox.useOutbox> = []; const Probe = () => { seen = outbox.useOutbox('c1', null); return null; }; render(<Probe />); return seen; })();
    expect(item).toMatchObject({ status: 'failed', error: 'Network lost' });

    outbox.retryMessage(item.id);
    expect(uploads.calls).toHaveLength(2);
    uploads.calls[1].resolve('chat/c1/drive/f1');
    await flush();
    expect(deliver).toHaveBeenCalledOnce();
    expect(deliver.mock.calls[0][1]).toEqual([{ upload, path: 'chat/c1/drive/f1' }]);
    expect(outbox.pendingCount()).toBe(0);
  });

  it('removing a message stops its uploads', async () => {
    const upload = outbox.startUpload('c1', new File(['x'], 'big.mov'));
    const item = outbox.queueMessage({ channelId: 'c1', parentId: null, userId: 'me', body: '', mentions: [], uploads: [upload] }, vi.fn());
    outbox.discardMessage(item.id);
    expect(uploads.calls[0].signal?.aborted).toBe(true);
    expect(outbox.pendingCount()).toBe(0);
  });

  it('the composer uploads as soon as a file is attached, and is free again at once', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const { container } = render(<Composer people={[]} placeholder="Message team" channelId="c1" onSubmit={onSubmit} autoFocus={false} />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['x'], 'design.fig')] } });
    expect(uploads.calls.map((c) => c.name)).toEqual(['design.fig']); // before sending
    await waitFor(() => expect(screen.getByRole('progressbar', { name: 'Uploading design.fig' })).toHaveAttribute('aria-valuenow', '40'));

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ uploads: [expect.objectContaining({ file: expect.objectContaining({ name: 'design.fig' }) })] }));
    expect(screen.queryByText('design.fig')).not.toBeInTheDocument();

    // The next message goes while the file is still uploading.
    fireEvent.change(screen.getByRole('textbox', { name: 'Message team' }), { target: { value: 'And one more thing' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'And one more thing', uploads: [] }));
    expect(uploads.calls[0].signal?.aborted).toBe(false); // handed over, not cancelled
  });

  it('a removed attachment stops uploading', () => {
    const { container } = render(<Composer people={[]} placeholder="Message team" channelId="c1" onSubmit={vi.fn()} autoFocus={false} />);
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [new File(['x'], 'oops.zip')] } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove oops.zip' }));
    expect(uploads.calls[0].signal?.aborted).toBe(true);
  });
});

describe('adding people', () => {
  it('adds a whole department at once', () => {
    state.people = [person('a', 'Ann', ['d1', 'Design']), person('b', 'Bob', ['d1', 'Design']), person('c', 'Cem', ['d2', 'Sales']), person('x', 'Already in', ['d1', 'Design'])];
    const onChange = vi.fn();
    render(<PeoplePicker selected={[]} onChange={onChange} exclude={['x']} />);
    fireEvent.click(screen.getByRole('radio', { name: /Design/ }));
    expect(screen.queryByText('Cem')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Select everyone in Design (2)' }));
    expect(onChange).toHaveBeenCalledWith(['a', 'b']);
  });
  it('picks several people one by one', () => {
    state.people = [person('a', 'Ann'), person('b', 'Bob')];
    const onChange = vi.fn();
    const view = render(<PeoplePicker selected={['a']} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Bob/ }));
    expect(onChange).toHaveBeenCalledWith(['a', 'b']);
    view.rerender(<PeoplePicker selected={['a', 'b']} onChange={onChange} />);
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });
});

describe('the chat list', () => {
  const channel = (over: Partial<ChannelSummary>): ChannelSummary => ({
    id: 'c', kind: 'dm', name: null, topic: null, posting_policy: 'everyone', is_default: false, last_message_at: null, starred: false,
    muted: false, role: 'member', unread_count: 0, mention_count: 0, dm_user_ids: [], hidden: false, ...over,
  } as ChannelSummary);

  it('names the conversation with yourself and keeps it writable', () => {
    const byId = new Map([['me', person('me', 'Mia Me')]]);
    expect(channelLabel({ kind: 'dm', name: null, dm_user_ids: [] }, byId, 'me')).toBe('Mia Me (you)');
    expect(isReadOnlyDm({ kind: 'dm', dm_user_ids: [] }, byId, 'me')).toBe(false);
  });

  it('offers to message yourself, first among direct messages', async () => {
    state.people = [person('me', 'Mia Me'), person('ali', 'Ali Abbas')];
    state.channels = [channel({ id: 'dm1', dm_user_ids: ['ali'] })];
    state.openDm.mockResolvedValue('self');
    render(<MemoryRouter><ChatSidebar /></MemoryRouter>);
    const you = screen.getByRole('button', { name: /Mia Me \(you\)/ });
    fireEvent.click(you);
    await waitFor(() => expect(state.openDm).toHaveBeenCalledWith([]));
  });

  it('shows what somebody is doing as a small moving icon, not a sentence', () => {
    state.people = [person('me', 'Mia Me'), person('ali', 'Ali Abbas')];
    state.channels = [channel({ id: 'dm1', dm_user_ids: ['ali'] }), channel({ id: 'dm2', dm_user_ids: ['ali', 'me', 'x'] })];
    state.activities = [{ channelId: 'dm1', parentId: null, userId: 'ali', sessionId: 's', kind: 'audio', active: true }];
    const { container } = render(<MemoryRouter><ChatSidebar /></MemoryRouter>);
    const row = screen.getByRole('link', { name: /Ali Abbas.*recording audio/ });
    expect(within(row).queryByText(/recording/)).not.toBeInTheDocument();
    expect(row.querySelector('.flow-voice')).not.toBeNull();
    expect(container.querySelector('.flow-typing')).toBeNull();
  });
});
