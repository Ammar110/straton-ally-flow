import { useRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Composer, type ComposerHandle } from '@/features/chat/components/Composer';
import { FileDropOverlay, useFileDropZone } from '@/features/chat/components/FileDropOverlay';

// Uploads that never finish: the composer only starts them.
vi.mock('@/features/chat/uploadChatFile', () => ({ uploadChatFile: () => new Promise(() => {}) }));
vi.mock('@/features/chat/api', () => ({
  useScheduledMessages: () => ({ data: [], isLoading: false, refetch: vi.fn() }),
  useScheduleMessage: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCancelScheduledMessage: () => ({ mutate: vi.fn(), isPending: false }),
}));

describe('chat composer', () => {
  it('highlights a typed person and sends a real mention', async () => {
    const person = { user_id: '12345678-1234-1234-1234-123456789abc', full_name: 'Ali Abbas', email: 'ali@example.com', avatar_url: null, designation: null };
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const { container } = render(<Composer people={[person]} placeholder="Message team" onSubmit={onSubmit} autoFocus={false} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Message team' }), { target: { value: 'Hi @Ali Abbas' } });
    expect(container.querySelector('[aria-hidden="true"] span.bg-primary\\/15')).toHaveTextContent('@Ali Abbas');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ body: `Hi <@${person.user_id}>`, mentions: [person.user_id] }));
  });

  it('formats selected text and sends its stored Markdown', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<Composer people={[]} placeholder="Message Ali Abbas" initialText="Hello team" onSubmit={onSubmit} channelId="channel-id" autoFocus={false} />);

    const input = screen.getByRole('textbox', { name: 'Message Ali Abbas' }) as HTMLTextAreaElement;
    input.setSelectionRange(6, 10);
    fireEvent.click(screen.getByRole('button', { name: 'Bold (Ctrl+B)' }));
    expect(input.value).toBe('Hello **team**');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ body: 'Hello **team**', mentions: [], files: [] }));
  });

  it('starts and clears typing while composing a message', async () => {
    const onTypingChange = vi.fn();
    render(<Composer people={[]} placeholder="Message Ali Abbas" onSubmit={vi.fn().mockResolvedValue(undefined)} onTypingChange={onTypingChange} channelId="channel-id" autoFocus={false} />);
    const input = screen.getByRole('textbox', { name: 'Message Ali Abbas' });

    fireEvent.change(input, { target: { value: 'Hello' } });
    expect(onTypingChange).toHaveBeenLastCalledWith(true);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    expect(onTypingChange).toHaveBeenLastCalledWith(false);
  });

  it('shows the live camera and previews a recorded clip before sending', async () => {
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    const mediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    const createObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const revokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue(stream) } });
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:clip-preview') });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    class FakeRecorder {
      static isTypeSupported() { return true; }
      mimeType = 'video/webm';
      state: RecordingState = 'inactive';
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['clip'], { type: this.mimeType }) } as BlobEvent);
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    let unmount = () => {};
    try {
      const onRecordingChange = vi.fn();
      ({ unmount } = render(<Composer people={[]} placeholder="Message Ali Abbas" onSubmit={vi.fn()} onRecordingChange={onRecordingChange} channelId="channel-id" autoFocus={false} />));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record video clip' })); });
      expect(screen.getByLabelText('Live camera preview')).toBeInTheDocument();
      expect(onRecordingChange).toHaveBeenLastCalledWith('video');

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Stop and attach/ })); });
      expect(screen.getByLabelText(/Preview video-clip-/)).toHaveAttribute('src', 'blob:clip-preview');
      expect(onRecordingChange).toHaveBeenLastCalledWith(null);
      expect(track.stop).toHaveBeenCalled();
    } finally {
      unmount();
      vi.unstubAllGlobals();
      if (mediaDevices) Object.defineProperty(navigator, 'mediaDevices', mediaDevices);
      else delete (navigator as Navigator & { mediaDevices?: MediaDevices }).mediaDevices;
      if (createObjectURL) Object.defineProperty(URL, 'createObjectURL', createObjectURL);
      else delete (URL as typeof URL & { createObjectURL?: typeof URL.createObjectURL }).createObjectURL;
      if (revokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', revokeObjectURL);
      else delete (URL as typeof URL & { revokeObjectURL?: typeof URL.revokeObjectURL }).revokeObjectURL;
    }
  });

  it('allows chat attachments larger than 25 MB and respects maxFileBytes when provided', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const { container, rerender } = render(<Composer people={[]} placeholder="Message team" onSubmit={onSubmit} autoFocus={false} />);
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const thirtyMb = new File(['x'], 'presentation.pdf', { type: 'application/pdf' });
    Object.defineProperty(thirtyMb, 'size', { value: 30 * 1024 * 1024 });

    fireEvent.change(fileInput, { target: { files: [thirtyMb] } });
    expect(screen.getByText('presentation.pdf')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ files: [thirtyMb] }));

    const tooBig = new File(['x'], 'archive.zip', { type: 'application/zip' });
    Object.defineProperty(tooBig, 'size', { value: 60 * 1024 * 1024 });
    rerender(<Composer people={[]} placeholder="Message team" onSubmit={onSubmit} maxFileBytes={50 * 1024 * 1024} autoFocus={false} />);
    fireEvent.change(fileInput, { target: { files: [tooBig] } });
    expect(screen.queryByText('archive.zip')).not.toBeInTheDocument();
  });

  it('shows a chat drop overlay when dragging files anywhere in chat and attaches dropped files to the composer', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    function ChatDropHarness() {
      const ref = useRef<ComposerHandle>(null);
      const dropZone = useFileDropZone({ enabled: true, onDropFiles: (files) => ref.current?.addFiles(files) });
      return (
        <section aria-label="general" {...dropZone.dropProps}>
          <FileDropOverlay visible={dropZone.dragging} target="#general" />
          <div>Message history</div>
          <Composer ref={ref} people={[]} placeholder="Message #general" onSubmit={onSubmit} autoFocus={false} />
        </section>
      );
    }

    render(<ChatDropHarness />);
    const section = screen.getByRole('region', { name: 'general' });

    fireEvent.dragEnter(section, { dataTransfer: { types: ['text/plain'] } });
    expect(screen.queryByText('Drop to upload to #general')).not.toBeInTheDocument();

    const dropped = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.dragEnter(section, { dataTransfer: { types: ['Files'] } });
    expect(screen.getByText('Drop to upload to #general')).toBeInTheDocument();

    fireEvent.drop(screen.getByText('Message history'), { dataTransfer: { types: ['Files'], files: [dropped] } });
    expect(screen.queryByText('Drop to upload to #general')).not.toBeInTheDocument();
    expect(screen.getByText('notes.txt')).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ files: [dropped] }));
  });
});
