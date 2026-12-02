/**
 * Permanently removes files whose trash period is over. Order matters: claim
 * (so it can't be restored), delete from Telegram, then delete the row. If
 * Telegram fails the row stays and the next run tries again.
 */
export async function purgeOnce({ config, telegram, store, log = console }) {
  let removed = 0;
  const due = (await store.rpc('drive_server_purge_list', { _days: config.trashDays, _limit: 100 })) ?? [];
  for (const file of due) {
    try {
      const claimed = await store.rpc('drive_server_purge_claim', { _file_id: file.file_id, _days: config.trashDays });
      if (!claimed) continue;
      await telegram.deleteMessage(file.peer, Number(file.message_id));
      await store.rpc('drive_server_purge_file', { _file_id: file.file_id });
      removed += 1;
    } catch (error) {
      log.error(`Drive: could not purge ${file.file_id}:`, error.message);
    }
  }
  // Files released by a deleted message, task or photo, and uploads nobody used.
  for (const file of (await store.rpc('drive_server_stored_purge_list', { _limit: 100 })) ?? []) {
    try {
      if (file.source === 'stored' && !(await store.rpc('drive_server_stored_purge_claim', { _id: file.id }))) continue;
      await telegram.deleteMessage('channel', Number(file.message_id));
      await store.rpc('drive_server_stored_purge', { _source: file.source, _id: file.id });
      removed += 1;
    } catch (error) {
      log.error(`Drive: could not purge ${file.source} ${file.id}:`, error.message);
    }
  }
  await store.rpc('drive_server_cleanup', { _days: config.trashDays });
  return removed;
}
