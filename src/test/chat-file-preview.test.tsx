import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatFilePreview } from '@/features/chat/components/ChatFilePreview';

vi.mock('@/features/chat/api', () => ({
  useFileLink: () => ({ data: { url: 'https://files.example/preview', download: 'https://files.example/download', type: null }, isLoading: false, error: null }),
}));
const docx = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock('docx-preview', () => ({ renderAsync: docx.render }));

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

  it('lays out a Word document in a frame where nothing can run', async () => {
    docx.render.mockImplementation(async (_data: ArrayBuffer, body: HTMLElement) => {
      body.innerHTML = '<div class="docx-wrapper"><section class="docx"><p>Page one</p></section></div>';
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(16) }));
    render(<ChatFilePreview file={{ file_name: 'report.docx', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size_bytes: 16, storage_path: 'report' }} onClose={vi.fn()} />);
    const frame = await screen.findByTitle('Preview of report.docx');
    await waitFor(() => expect(docx.render).toHaveBeenCalledOnce());
    const options = docx.render.mock.calls[0][3];
    expect(options).toMatchObject({ renderAltChunks: false, breakPages: true, ignoreFonts: false });
    expect(frame.getAttribute('sandbox')).not.toMatch(/allow-scripts/);
    await waitFor(() => expect((frame as HTMLIFrameElement).contentDocument?.body.textContent).toContain('Page one'));
  });

  it('shows a CSV file as a table', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new TextEncoder().encode('Name,Amount\n"Doe, Jane",1200\n').buffer }));
    render(<ChatFilePreview file={{ file_name: 'pay.csv', mime_type: 'text/csv', size_bytes: 40, storage_path: 'pay' }} onClose={vi.fn()} />);
    expect(await screen.findByRole('cell', { name: 'Doe, Jane' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '1200' })).toHaveClass('text-right');
    expect(screen.getByRole('tab', { name: 'pay.csv' })).toHaveAttribute('aria-selected', 'true');
  });
});
