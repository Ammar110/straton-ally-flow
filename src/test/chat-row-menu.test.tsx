import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ChatSidebar from '@/features/chat/components/ChatSidebar';
import { NewDmDialog, SearchMessagesDialog } from '@/features/chat/components/dialogs';
import type { ChannelSummary } from '@/features/chat/types';

// A tiny stand-in for the server, so the real hooks, cache updates and menu run together.
const server = vi.hoisted(() => ({
  channels: [] as ChannelSummary[],
  failHide: false,
  calls: [] as { name: string; args: unknown }[],
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('sonner', () => ({ toast }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me', accessRole: 'member' } }) }));
vi.mock('@/features/chat/useChatSocket', () => ({ useChatActivities: () => [] }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: async (name: string, args: Record<string, unknown>) => {
      server.calls.push({ name, args });
      if (name === 'get_my_channels') return { data: structuredClone(server.channels), error: null };
      if (name === 'get_chat_directory') {
        return { data: ['ann', 'ben'].map((id) => ({ user_id: id, full_name: id === 'ann' ? 'Ann Lee' : 'Ben Roy', avatar_url: null, designation: null, email: `${id}@example.com`, status: 'active' })), error: null };
      }
      if (name === 'set_chat_hidden') {
        await new Promise((resolve) => setTimeout(resolve, 30)); // long enough for the row to be gone first
        if (server.failHide) return { data: null, error: { message: 'offline' } };
        server.channels = server.channels.map((c) => (c.id === args._channel_id ? { ...c, hidden: args._hidden as boolean } : c));
        return { data: null, error: null };
      }
      if (name === 'get_or_create_dm') return { data: 'dm-ann', error: null };
      return { data: [], error: null };
    },
    from: (table: string) => ({
      update: (patch: Partial<ChannelSummary>) => ({
        eq: (_channel: string, id: string) => ({
          eq: async () => {
            server.calls.push({ name: `update ${table}`, args: { id, patch } });
            server.channels = server.channels.map((c) => (c.id === id ? { ...c, ...patch } : c));
            return { data: null, error: null };
          },
        }),
      }),
    }),
  },
}));

const chat = (id: string, patch: Partial<ChannelSummary>): ChannelSummary => ({
  id, kind: 'dm', name: null, topic: null, posting_policy: 'everyone', is_default: false, last_message_at: '2026-12-01T10:00:00Z',
  starred: false, muted: false, role: 'member', unread_count: 0, mention_count: 0, dm_user_ids: null, hidden: false, ...patch,
});

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

function open(path = '/chat/general', extra?: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <ChatSidebar />
        {extra}
        <Where />
        <Routes><Route path="*" element={null} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const row = (name: string) => within(screen.getByRole('navigation', { name: 'Channels' })).queryByRole('link', { name });
async function choose(name: string, item: string) {
  const trigger = await screen.findByRole('button', { name: `Options for ${name}` });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
}

describe('chat list options menu', () => {
  beforeEach(() => {
    server.channels = [
      chat('general', { kind: 'public', name: 'general', is_default: true }),
      chat('dm-ann', { dm_user_ids: ['ann'] }),
      chat('dm-ben', { dm_user_ids: ['ben'] }),
    ];
    server.failHide = false;
    server.calls = [];
    toast.success.mockReset();
    toast.error.mockReset();
  });

  it('gives every row a menu, and offers Remove for direct messages only', async () => {
    open();
    const trigger = await screen.findByRole('button', { name: 'Options for general' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(await screen.findByRole('menuitem', { name: 'Star' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Mute' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Remove from list' })).not.toBeInTheDocument();
    expect(trigger.closest('a')).toBeNull();
  });

  it('stars and mutes through the membership row', async () => {
    open();
    await choose('Ann Lee', 'Star');
    expect(await screen.findByRole('button', { name: 'Starred' })).toBeInTheDocument();
    await choose('Ann Lee', 'Mute');
    await waitFor(() => expect(server.calls.filter((c) => c.name === 'update channel_members').map((c) => c.args)).toEqual([
      { id: 'dm-ann', patch: { starred: true } },
      { id: 'dm-ann', patch: { muted: true } },
    ]));
  });

  it('removes a chat from this list only, keeps the others, and can undo', async () => {
    open();
    await choose('Ann Lee', 'Remove from list');
    await waitFor(() => expect(row('Ann Lee')).toBeNull());
    expect(row('Ben Roy')).not.toBeNull();
    expect(server.channels.map((c) => c.id)).toEqual(['general', 'dm-ann', 'dm-ben']);
    expect(server.calls.filter((c) => c.name.startsWith('update') || c.name.startsWith('set_')).map((c) => c.name)).toEqual(['set_chat_hidden']);
    expect(screen.getByTestId('where')).toHaveTextContent('/chat/general');

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    await act(async () => toast.success.mock.calls[0][1].action.onClick());
    await waitFor(() => expect(row('Ann Lee')).not.toBeNull());
  });

  it('leaves the conversation when the open chat is removed', async () => {
    open('/chat/dm-ann');
    await choose('Ann Lee', 'Remove from list');
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/chat'));
    await waitFor(() => expect(row('Ann Lee')).toBeNull());
  });

  it('hides a removed chat from Starred too', async () => {
    server.channels[1] = chat('dm-ann', { dm_user_ids: ['ann'], starred: true, hidden: true });
    open();
    await waitFor(() => expect(row('Ben Roy')).not.toBeNull());
    expect(row('Ann Lee')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Starred' })).not.toBeInTheDocument();
  });

  it('puts the chat back and says so when the server refuses', async () => {
    server.failHide = true;
    open();
    await choose('Ann Lee', 'Remove from list');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not remove this chat'));
    await waitFor(() => expect(row('Ann Lee')).not.toBeNull());
  });

  it('keeps removed chats findable in search and in New message', async () => {
    server.channels[1] = chat('dm-ann', { dm_user_ids: ['ann'], hidden: true });
    const view = open('/chat/general', <SearchMessagesDialog open onOpenChange={vi.fn()} />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Search messages or people' }), { target: { value: 'Ann' } });
    fireEvent.click(await screen.findByRole('button', { name: /Ann Lee/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('/chat/dm-ann');
    view.unmount();

    open('/chat/general', <NewDmDialog open onOpenChange={vi.fn()} />);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByText('Ann Lee'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Open conversation' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/chat/dm-ann'));
  });
});
