import { createClient } from '@supabase/supabase-js';

export function createChatSocketAccess(supabaseUrl, publishableKey) {
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const authClient = createClient(supabaseUrl, publishableKey, options);

  return {
    async authenticate(token) {
      const { data, error } = await authClient.auth.getUser(token);
      if (error || !data.user) return null;
      let expiresAt;
      try {
        expiresAt = Number(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).exp) * 1000;
      } catch {
        return null;
      }
      if (!Number.isFinite(expiresAt)) return null;
      const db = createClient(supabaseUrl, publishableKey, {
        ...options,
        global: { headers: { Authorization: `Bearer ${token}` } },
      });
      return { userId: data.user.id, name: data.user.user_metadata?.full_name || data.user.email?.split('@')[0], expiresAt, db };
    },

    async authorize(actor, channelId, parentId) {
      const { data: canRead, error: readError } = await actor.db.rpc('can_read_channel', { _channel_id: channelId });
      if (readError || !canRead) return { canRead: false, canPost: false };
      if (parentId) {
        const { data: parent, error } = await actor.db.from('messages')
          .select('id').eq('id', parentId).eq('channel_id', channelId).is('parent_id', null).maybeSingle();
        if (error || !parent) return { canRead: false, canPost: false };
      }
      const { data: canPost, error: postError } = await actor.db.rpc('can_post_in_channel', { _channel_id: channelId });
      return { canRead: true, canPost: !postError && Boolean(canPost) };
    },

    async authorizeDrive(actor, driveId) {
      const { data, error } = await actor.db.rpc('can_view_drive', { _drive_id: driveId });
      return !error && Boolean(data);
    },

    async verifyMessage(actor, channelId, parentId, messageId) {
      let query = actor.db.from('messages').select('id')
        .eq('id', messageId).eq('channel_id', channelId).eq('user_id', actor.userId);
      query = parentId ? query.eq('parent_id', parentId) : query.is('parent_id', null);
      const { data, error } = await query.maybeSingle();
      return !error && Boolean(data);
    },
  };
}
