import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { EmojiPicker } from '@/features/chat/components/EmojiPicker';
import { DEFAULT_QUICK_EMOJI } from '@/features/chat/emoji';

beforeEach(() => localStorage.clear());

describe('reaction shortcuts', () => {
  it('starts from the default quick reactions', () => {
    render(<EmojiPicker onPick={() => {}} quick={DEFAULT_QUICK_EMOJI} onQuickChange={() => {}} />);
    expect(screen.getByText('Quick reactions')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Edit quick reactions/ })).toBeInTheDocument();
  });

  it('adds any emoji to the quick reactions and can remove it again', () => {
    let quick = [...DEFAULT_QUICK_EMOJI];
    const onQuickChange = (next: string[]) => { quick = next; };
    render(<EmojiPicker onPick={() => {}} quick={quick} onQuickChange={onQuickChange} />);

    fireEvent.click(screen.getByRole('button', { name: /Edit quick reactions/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Animals & nature' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add bear to quick reactions' }));
    expect(quick).toContain('🐻');

    fireEvent.click(screen.getByRole('button', { name: 'Remove 👍 from quick reactions' }));
    expect(quick).not.toContain('👍');
  });

  it('finds an emoji by name and reacts with it', () => {
    const picked: string[] = [];
    render(<EmojiPicker onPick={(emoji) => picked.push(emoji)} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Search emoji' }), { target: { value: 'rocket' } });
    fireEvent.click(screen.getByRole('button', { name: 'React with 🚀' }));
    expect(picked).toEqual(['🚀']);
  });
});
