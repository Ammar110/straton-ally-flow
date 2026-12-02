import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ThreadPane } from '@/features/chat/components/ThreadPane';
import type { ChatMessage } from '@/features/chat/types';

const threadTestState = vi.hoisted(() => ({ mode: 'loading', refetch: vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/features/chat/api', () => ({
  useThread: () => ({
    data: undefined,
    isLoading: threadTestState.mode === 'loading',
    isFetching: threadTestState.mode === 'loading',
    isError: threadTestState.mode === 'error',
    error: new Error('Network unavailable'),
    refetch: threadTestState.refetch,
  }),
  useSendMessage: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('@/features/chat/useChatSocket', () => ({
  useTypingRoom: () => ({ activities: [], notifyTyping: vi.fn(), notifyRecording: vi.fn() }),
}));
vi.mock('@/features/chat/receipts', () => ({ messageReceipt: () => ({}), useSeenMarker: vi.fn(), useThreadReaders: () => [] }));
vi.mock('@/features/chat/components/MessageItem', () => ({
  MessageItem: ({ message }: { message: ChatMessage }) => <p>{message.body}</p>,
}));
vi.mock('@/features/chat/components/MessageList', () => ({ shouldGroup: () => false }));
vi.mock('@/features/chat/components/Composer', () => ({ Composer: () => null }));
vi.mock('@/features/chat/components/TypingIndicator', () => ({ TypingIndicator: () => null }));
vi.mock('@/features/chat/components/OutgoingMessages', () => ({ OutgoingMessages: () => null, useSendWhenUploaded: () => vi.fn() }));

describe('thread pane', () => {
  it('shows the selected message while replies are loading', () => {
    threadTestState.mode = 'loading';
    const parent = {
      id: 'parent-id', channel_id: 'channel-id', body: 'A message in this thread', parent_id: null,
    } as ChatMessage;
    render(<ThreadPane socket={null} parentId={parent.id} initialParent={parent} channelTitle="#general" byId={new Map()} people={[]} canPost={false} canReact={false} onClose={vi.fn()} />);
    expect(screen.getByText('A message in this thread')).toBeInTheDocument();
    expect(screen.getByText('Loading replies…')).toBeInTheDocument();
  });

  it('shows the thread and a retry action when loading fails', () => {
    threadTestState.mode = 'error';
    threadTestState.refetch.mockClear();
    const parent = { id: 'parent-id', channel_id: 'channel-id', body: 'Saved parent message', parent_id: null } as ChatMessage;
    render(<ThreadPane socket={null} parentId={parent.id} initialParent={parent} channelTitle="#general" byId={new Map()} people={[]} canPost={false} canReact={false} onClose={vi.fn()} />);
    expect(screen.getByText('Saved parent message')).toBeInTheDocument();
    expect(screen.getByText('Could not load thread replies.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(threadTestState.refetch).toHaveBeenCalledOnce();
  });
});
