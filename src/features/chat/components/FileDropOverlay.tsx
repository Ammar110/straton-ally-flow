import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Upload } from 'lucide-react';
import { formatBytes } from '../format';

function hasDraggedFiles(event: DragEvent | globalThis.DragEvent) {
  const types = event.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes('Files'));
}

export function useFileDropZone({ enabled, onDropFiles }: { enabled: boolean; onDropFiles: (files: FileList) => void }) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);

  useEffect(() => {
    if (!enabled) {
      depth.current = 0;
      setDragging(false);
      return;
    }
    const block = (event: globalThis.DragEvent) => {
      if (hasDraggedFiles(event)) event.preventDefault();
    };
    const clear = () => {
      depth.current = 0;
      setDragging(false);
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    window.addEventListener('dragend', clear);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
      window.removeEventListener('dragend', clear);
    };
  }, [enabled]);

  return {
    dragging,
    dropProps: {
      onDragEnter: (event: DragEvent) => {
        if (!enabled || !hasDraggedFiles(event)) return;
        depth.current += 1;
        setDragging(true);
      },
      onDragLeave: (event: DragEvent) => {
        if (!enabled || !hasDraggedFiles(event)) return;
        depth.current = Math.max(depth.current - 1, 0);
        if (depth.current === 0) setDragging(false);
      },
      onDragOver: (event: DragEvent) => {
        if (!enabled || !hasDraggedFiles(event)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      },
      onDrop: (event: DragEvent) => {
        depth.current = 0;
        setDragging(false);
        if (!enabled || event.defaultPrevented || !hasDraggedFiles(event)) return;
        event.preventDefault();
        if (event.dataTransfer.files.length > 0) onDropFiles(event.dataTransfer.files);
      },
    },
  };
}

export function FileDropOverlay({ visible, target, maxFileBytes }: { visible: boolean; target: string; maxFileBytes?: number }) {
  if (!visible) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute inset-3 z-30 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-primary bg-background/90 p-6 text-center shadow-lg backdrop-blur-sm"
    >
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
        <Upload className="h-6 w-6" aria-hidden />
      </span>
      <p className="mt-3 text-[15px] font-semibold text-foreground">Drop to upload to {target}</p>
      <p className="mt-1 text-[13px] text-muted-foreground">
        Attach files to send in this conversation
        {maxFileBytes && Number.isFinite(maxFileBytes) ? ` · Up to ${formatBytes(maxFileBytes)} per file` : ''}
      </p>
    </div>
  );
}

