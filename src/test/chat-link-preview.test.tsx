import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractPreviewUrls } from '@/features/chat/link-preview';
import { LinkPreviewCard } from '@/features/chat/components/LinkPreviewCard';

afterEach(() => vi.unstubAllGlobals());

describe('chat link previews', () => {
  it('deduplicates message links and ignores code examples', () => {
    const links = extractPreviewUrls('Read [the guide](https://example.com/docs). https://example.com/docs\n```\nhttps://private.example/code\n```');
    expect(links).toEqual(['https://example.com/docs']);
  });

  it('shows fetched title, description, and image with a clickable destination', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ url: 'https://example.com/post', hostname: 'example.com', siteName: 'Example', title: 'Project update', description: 'A useful summary.', image: 'https://example.com/cover.jpg' }),
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(<QueryClientProvider client={client}><LinkPreviewCard url="https://example.com/post" token="test-token" /></QueryClientProvider>);
    expect(await screen.findByText('Project update')).toBeInTheDocument();
    expect(screen.getByText('A useful summary.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Project update' })).toHaveAttribute('href', 'https://example.com/post');
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://example.com/cover.jpg');
  });
});
