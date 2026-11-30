import * as tus from 'tus-js-client';
import { supabase } from '@/integrations/supabase/client';

const RESUMABLE_THRESHOLD = 6 * 1024 * 1024;
const CHUNK_SIZE = 6 * 1024 * 1024;

function resumableEndpoint() {
  const url = new URL(import.meta.env.VITE_SUPABASE_URL);
  if (url.hostname.endsWith('.supabase.co') && !url.hostname.endsWith('.storage.supabase.co')) {
    url.hostname = url.hostname.replace(/\.supabase\.co$/, '.storage.supabase.co');
  }
  url.pathname = '/storage/v1/upload/resumable';
  return url.toString();
}

/** Video clips and large files use Supabase's TUS endpoint; small other files use the simple path. */
export async function uploadChatFile(path: string, file: File, onProgress?: (percent: number) => void) {
  const bucket = 'chat-files';
  if (file.size <= RESUMABLE_THRESHOLD && !file.type.startsWith('video/')) {
    const { error } = await supabase.storage.from(bucket).upload(path, file, { contentType: file.type || undefined });
    if (error) throw error;
    onProgress?.(100);
    return;
  }

  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session) throw new Error('Sign in again before uploading this clip');
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY;

  await new Promise<void>((resolve, reject) => {
    const upload = new tus.Upload(file, {
      endpoint: resumableEndpoint(),
      headers: { authorization: `Bearer ${session.access_token}`, apikey: key },
      metadata: { bucketName: bucket, objectName: path, contentType: file.type || 'application/octet-stream' },
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      chunkSize: CHUNK_SIZE,
      retryDelays: [0, 1_000, 3_000, 5_000, 10_000],
      onProgress: (uploaded, total) => onProgress?.(Math.round(uploaded / total * 100)),
      onError: reject,
      onSuccess: () => resolve(),
    });
    upload.start();
  });
}
