import type { DirectoryPerson } from './types';

export type ActivityView = { userId: string; kind: 'typing' | 'audio' | 'video'; parentId?: string | null };

export function activityLabel(activity: ActivityView, byId: Map<string, DirectoryPerson>) {
  const name = byId.get(activity.userId)?.full_name?.trim().split(/\s+/)[0] || 'Someone';
  if (activity.kind === 'audio') return `${name} is recording audio`;
  if (activity.kind === 'video') return `${name} is recording video`;
  return `${name} is typing`;
}

export function activityPriority(kind: ActivityView['kind']) {
  return kind === 'video' ? 3 : kind === 'audio' ? 2 : 1;
}
