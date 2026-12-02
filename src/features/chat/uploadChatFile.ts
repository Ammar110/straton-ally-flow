import { attachmentPath, uploadAttachment } from '@/features/drive/attachments';

/**
 * Stores a chat attachment (file, voice clip or video clip) in the shared
 * drive's storage and returns the path to save with the message. Uploads in
 * chunks with progress, and continues after a lost connection.
 */
export async function uploadChatFile(channelId: string, file: File, onProgress?: (percent: number) => void, signal?: AbortSignal) {
  const id = await uploadAttachment(file, { kind: 'chat', scopeId: channelId }, {
    onProgress: (sent) => onProgress?.(Math.round((sent / file.size) * 100)),
    signal,
  });
  onProgress?.(100);
  return attachmentPath(channelId, id);
}
