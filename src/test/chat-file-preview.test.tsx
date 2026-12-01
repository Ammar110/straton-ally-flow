import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatFilePreview } from '@/features/chat/components/ChatFilePreview';

vi.mock('@/features/chat/api', () => ({
  useFileLink: () => ({ data: { url: 'https://files.example/preview', download: 'https://files.example/download', type: null }, isLoading: false, error: null }),
}));
vi.mock('mammoth/mammoth.browser', () => ({ default: { convertToHtml: async () => ({ value: '<p>Safe document</p><img src="x" onerror="alert(1)"><script>alert(2)</script>' }) } }));

afterEach(() => vi.unstubAllGlobals());

describe('chat file previews', () => {
  it('shows a clear fallback for unsupported files', () => {
    render(<ChatFilePreview file={{ file_name: 'archive.zip', mime_type: 'application/zip', size_bytes: 1024, storage_path: 'archive' }} onClose={vi.fn()} />);
    expect(screen.getByText('This file type has no preview. Download it to open it.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /download/i })).toBeEnabled();
  });

  it('loads only a bounded text preview', async () => {
    const cancel = vi.fn();
    const read = vi.fn().mockResolvedValueOnce({ done: false, value: new TextEncoder().encode('hello chat') }).mockResolvedValueOnce({ done: true });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, body: { getReader: () => ({ read, cancel }) }, headers: { get: () => 'bytes 0-9/700000' } });
    vi.stubGlobal('fetch', fetchMock);
    render(<ChatFilePreview file={{ file_name: 'notes.txt', mime_type: 'text/plain', size_bytes: 700000, storage_path: 'notes' }} onClose={vi.fn()} />);
    expect(await screen.findByText('hello chat')).toBeInTheDocument();
    expect(screen.getByText(/Showing the first 512 KB/)).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('https://files.example/preview', expect.objectContaining({ headers: { Range: 'bytes=0-524287' } })));
  });

  it('sanitizes converted DOCX content before rendering', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(16) }));
    render(<ChatFilePreview file={{ file_name: 'report.docx', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size_bytes: 16, storage_path: 'report' }} onClose={vi.fn()} />);
    expect(await screen.findByText('Safe document')).toBeInTheDocument();
    expect(document.body.querySelector('script')).toBeNull();
    expect(document.body.querySelector('img')).not.toHaveAttribute('onerror');
  });
});
