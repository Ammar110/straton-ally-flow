import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MessageItem } from '@/features/chat/components/MessageItem';
import type { ChatMessage, DirectoryPerson } from '@/features/chat/types';

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'recipient', accessRole: 'employee' }, session: null }),
}));
vi.mock('@/features/chat/api', () => ({
  useEditMessage: () => ({ mutateAsync: vi.fn() }),
  useDeleteMessage: () => ({ mutate: vi.fn() }),
  useToggleReaction: () => ({ mutate: vi.fn() }),
  useFileLink: () => ({ data: null }),
}));

describe('Flow join notices', () => {
  it('renders the person and join event as a system card in a DM', () => {
    const sender: DirectoryPerson = {
      user_id: 'sender', full_name: 'Ali Abbas', avatar_url: null, designation: null, email: 'ali@example.com', status: 'active',
    };
    const message: ChatMessage = {
      id: 'join-1', channel_id: 'dm-1', user_id: sender.user_id, author_kind: 'system',
      parent_id: null, body: 'joined Flow', mentions: [],
      metadata: { event: 'user_joined_flow', subject_user_id: sender.user_id, subject_name: sender.full_name },
      reply_count: 0, last_reply_at: null, edited_at: null, deleted_at: null,
      created_at: '2026-11-30T12:00:00Z', reactions: [], message_attachments: [],
    };

    render(<MessageItem message={message} compact={false} byId={new Map([[sender.user_id, sender]])} people={[sender]} canReact onOpenThread={vi.fn()} />);

    expect(screen.getByRole('note')).toHaveTextContent('Ali Abbas joined Flow');
    expect(screen.getByText('You can message each other here.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reply in thread' })).not.toBeInTheDocument();
    expect(screen.queryByText('Workflow')).not.toBeInTheDocument();
  });
});
