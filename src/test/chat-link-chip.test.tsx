import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RichText } from '@/features/chat/format';

const body = '[Test Note - Check](/drive/abc/notes?note=def)';

describe('link chip', () => {
  it('opens the card on click', async () => {
    render(<RichText body={body} byId={new Map()} />);
    fireEvent.click(screen.getByText('Test Note - Check'));
    expect(await screen.findByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(screen.getByText('In this workspace')).toBeInTheDocument();
  });

  it('opens the card on hover and closes when the pointer leaves', async () => {
    render(<RichText body={body} byId={new Map()} />);
    const chip = screen.getByText('Test Note - Check').closest('a')!;
    fireEvent.pointerEnter(chip);
    expect(await screen.findByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(screen.getByText(/\/drive\/abc\/notes\?note=def/)).toBeInTheDocument();
    fireEvent.pointerLeave(chip);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull());
  });
});
