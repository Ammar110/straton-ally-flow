import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useChatSocket } from '@/features/chat/useChatSocket';
import { driveKeys } from './api';

export function useNotesRealtime(driveId: string, enabled: boolean) {
  const socket = useChatSocket();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!socket || !enabled || !driveId) return;
    const join = () => socket.emit('drive:join', { driveId });
    const changed = (event: { driveId?: string }) => {
      if (event?.driveId !== driveId) return;
      void queryClient.invalidateQueries({ queryKey: driveKeys.notes(driveId) });
      void queryClient.invalidateQueries({ queryKey: ['drive', 'notes-search', driveId] });
      void queryClient.invalidateQueries({ queryKey: driveKeys.notePreviews(driveId) });
      void queryClient.invalidateQueries({ queryKey: driveKeys.unreadActivity() });
      void queryClient.invalidateQueries({ queryKey: ['drive', 'note-comments'] });
    };
    socket.on('connect', join);
    socket.on('drive:notes:changed', changed);
    if (socket.connected) join();
    return () => {
      socket.emit('drive:leave', { driveId });
      socket.off('connect', join);
      socket.off('drive:notes:changed', changed);
    };
  }, [socket, driveId, enabled, queryClient]);
}
