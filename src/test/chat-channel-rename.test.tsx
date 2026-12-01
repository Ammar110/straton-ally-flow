import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const renameMutateAsync = vi.fn();

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'adm', accessRole: 'admin' } }) }));
vi.mock('@/features/chat/api', () => ({
  useAddMembers: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useBrowseChannels: () => ({ data: [], isLoading: false }),
  useCreateChannel: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDirectory: () => ({ people: [], byId: new Map() }),
  useJoinChannel: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useMessageSearch: () => ({ data: [], isFetching: false }),
  useMyChannels: () => ({ data: [] }),
  useOpenDm: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRenameChannel: () => ({ mutateAsync: renameMutateAsync, isPending: false }),
}));

const { RenameChannelDialog, channelSlug } = await import('@/features/chat/components/dialogs');

describe('channel renaming', () => {
  beforeEach(() => {
    renameMutateAsync.mockReset().mockResolvedValue(undefined);
  });

  it('normalizes channel names into lowercase hyphenated slugs', () => {
    expect(channelSlug('  Sales & Growth!  ')).toBe('sales-growth');
    expect(channelSlug('---')).toBe('');
    expect(channelSlug('project_alpha')).toBe('project-alpha');
  });

  it('renames a channel with a normalized slug and disables saving unchanged or empty names', async () => {
    const onOpenChange = vi.fn();
    render(
      <MemoryRouter>
        <RenameChannelDialog channelId="c1" currentName="marketing" isPrivate={false} open onOpenChange={onOpenChange} />
      </MemoryRouter>,
    );

    const save = screen.getByRole('button', { name: 'Save name' });
    expect(save).toBeDisabled();

    const input = screen.getByLabelText('Name');
    fireEvent.change(input, { target: { value: '---' } });
    expect(save).toBeDisabled();

    fireEvent.change(input, { target: { value: 'Growth Team!' } });
    expect(screen.getByText('Will be saved as #growth-team')).toBeInTheDocument();
    expect(save).toBeEnabled();

    await act(async () => {
      fireEvent.click(save);
    });
    expect(renameMutateAsync).toHaveBeenCalledWith({ channelId: 'c1', name: 'growth-team' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

