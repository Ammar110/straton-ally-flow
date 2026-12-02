import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import ChatSidebar from '@/features/chat/components/ChatSidebar';
import { SearchMessagesDialog } from '@/features/chat/components/dialogs';
import type { ChannelSummary, DirectoryPerson } from '@/features/chat/types';

const state = vi.hoisted(() => ({
  role: 'member' as 'member' | 'admin',
  channels: [] as ChannelSummary[],
  people: [] as DirectoryPerson[],
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'me', accessRole: state.role } }),
}));
vi.mock('@/features/chat/useChatSocket', () => ({ useChatActivities: () => [] }));
vi.mock('@/features/chat/api', () => ({
  useMyChannels: () => ({ data: state.channels, isLoading: false }),
  useDirectory: () => ({
    people: state.people.filter((person) => person.status === 'active'),
    byId: new Map(state.people.map((person) => [person.user_id, person])),
    isLoading: false,
  }),
  useMessageSearch: () => ({ data: [], isFetching: false }),
  useUpdateMembership: () => ({ mutate: vi.fn() }),
  useSetChatHidden: () => ({ mutate: vi.fn() }),
  useOpenDm: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

function person(id: string, name: string, status: DirectoryPerson['status'] = 'active'): DirectoryPerson {
  return { user_id: id, full_name: name, avatar_url: null, designation: null, email: `${id}@example.com`, status };
}

function dm(id: string, memberId: string, index: number): ChannelSummary {
  return {
    id, kind: 'dm', name: null, topic: null, posting_policy: 'everyone', is_default: false,
    last_message_at: new Date(2026, 0, index + 1).toISOString(), starred: false, muted: false,
    role: 'member', unread_count: 0, mention_count: 0, dm_user_ids: [memberId],
  };
}

describe('direct messages with inactive teammates', () => {
  beforeEach(() => {
    state.role = 'member';
    state.channels = [];
    state.people = [];
  });

  it('shows eight active DMs first and reveals the rest on request', () => {
    state.people = Array.from({ length: 10 }, (_, index) => person(`user-${index}`, `Teammate ${index}`));
    state.channels = state.people.map((member, index) => dm(`dm-${index}`, member.user_id, index));
    render(<MemoryRouter><ChatSidebar /></MemoryRouter>);

    const nav = screen.getByRole('navigation', { name: 'Channels' });
    expect(within(nav).getAllByRole('link')).toHaveLength(8);
    fireEvent.click(within(nav).getByRole('button', { name: 'Load more (2)' }));
    expect(within(nav).getAllByRole('link')).toHaveLength(10);
    fireEvent.click(within(nav).getByRole('button', { name: 'Show fewer' }));
    expect(within(nav).getAllByRole('link')).toHaveLength(8);
  });

  it('hides inactive DMs for members but keeps them searchable by name', async () => {
    state.people = [person('former', 'Former Teammate', 'inactive')];
    state.channels = [dm('old-dm', 'former', 0)];
    render(<MemoryRouter><ChatSidebar /><SearchMessagesDialog open onOpenChange={vi.fn()} /></MemoryRouter>);

    expect(screen.queryByRole('link', { name: /Former Teammate/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search messages or people' }), { target: { value: 'Former' } });
    await waitFor(() => expect(screen.getByRole('button', { name: /Former Teammate/ })).toBeInTheDocument());
    expect(screen.getByText('Read-only')).toBeInTheDocument();
  });

  it('shows admins the saved name with a deactivation marker', () => {
    state.role = 'admin';
    state.people = [person('former', 'Former Teammate', 'inactive')];
    state.channels = [dm('old-dm', 'former', 0)];
    render(<MemoryRouter><ChatSidebar /></MemoryRouter>);

    expect(screen.getByRole('link', { name: 'Former Teammate, deactivated' })).toBeInTheDocument();
  });
});
