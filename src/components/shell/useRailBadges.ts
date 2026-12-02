import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useMyChannels } from '@/features/chat/api';
import { useDriveUnreadActivity } from '@/features/drive/api';
import { useOverview } from '@/features/mail/api';
import { useMyTasks } from '@/features/projects/api';
import { getDateInTimeZone, PAKISTAN_TIME_ZONE } from '@/lib/timezones';
import { can, type Permission } from '@/lib/permissions';
import type { AuthUser } from '@/lib/auth';
import { useUnreadNotifications } from './useUnreadNotifications';

type Badge = { value: string; label: string; tone?: 'green' | 'amber' };
export type RailBadges = Partial<Record<string, Badge>>;

const today = () => getDateInTimeZone(new Date(), PAKISTAN_TIME_ZONE);

export function useRailBadges(user: AuthUser | null): RailBadges {
  const allowed = (permission: Permission) => Boolean(user && can(user, permission));
  const employeeId = user?.employeeId ?? null;
  const notifications = useUnreadNotifications();
  const channels = useMyChannels(allowed('chat.use'));
  const mail = useOverview(allowed('mail.use'));
  const tasks = useMyTasks(allowed('projects.use'));
  const drive = useDriveUnreadActivity(allowed('drive.use'));
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const clock = useQuery({
    queryKey: ['home', 'clock', employeeId, today()],
    enabled: Boolean(employeeId && allowed('attendance.self')),
    refetchInterval: 60_000,
    queryFn: async () => {
      const columns = 'date,in_time,out_time,check_in_at,check_out_at,break_start_at,status';
      const [open, current] = await Promise.all([
        supabase.from('attendance').select(columns).eq('employee_id', employeeId!).not('in_time', 'is', null).is('out_time', null).order('check_in_at', { ascending: false }).limit(1).maybeSingle(),
        supabase.from('attendance').select(columns).eq('employee_id', employeeId!).eq('date', today()).maybeSingle(),
      ]);
      if (open.error) throw open.error;
      if (current.error) throw current.error;
      return open.data ?? current.data ?? null;
    },
  });

  const badges: RailBadges = {};
  const unreadNotifications = notifications.data ?? 0;
  if (unreadNotifications > 0) badges.home = { value: String(unreadNotifications), label: `${unreadNotifications} unread notifications` };
  const unreadChat = (channels.data ?? []).filter((channel) => !channel.muted && !channel.hidden).reduce((sum, channel) => sum + channel.unread_count, 0);
  if (unreadChat > 0) badges.chat = { value: String(unreadChat), label: `${unreadChat} unread messages` };
  const unreadMail = (mail.data ?? []).reduce((sum, account) => sum + (account.folders?.find((folder) => folder.role === 'inbox')?.unread ?? 0), 0);
  if (unreadMail > 0) badges.mail = { value: String(unreadMail), label: `${unreadMail} unread emails` };
  const openTasks = (tasks.data ?? []).filter((task) => task.status_category !== 'done').length;
  if (openTasks > 0 && allowed('projects.use')) badges.projects = { value: String(openTasks), label: `${openTasks} open tasks` };
  const driveUpdates = (drive.data ?? []).reduce((sum, entry) => sum + Number(entry.unread_count), 0);
  if (driveUpdates > 0) badges.drive = { value: String(driveUpdates), label: `${driveUpdates} new Drive files or notes` };

  const row = clock.data;
  if (employeeId && allowed('attendance.self') && !clock.isLoading && !clock.isError) {
    if ((row?.in_time || row?.check_in_at) && !row.out_time && !row.check_out_at) {
      const started = row.check_in_at ? Date.parse(row.check_in_at) : Date.parse(`${row.date}T${row.in_time}+05:00`);
      const minutes = Number.isFinite(started) ? Math.max(0, Math.floor((now - started) / 60_000)) : 0;
      badges.attendance = row.break_start_at
        ? { value: '⏸', label: 'On break', tone: 'amber' }
        : { value: minutes >= 60 ? `${Math.floor(minutes / 60)}h` : `${minutes}m`, label: `Clocked in for ${Math.floor(minutes / 60)}h ${minutes % 60}m`, tone: 'green' };
    } else if (row?.status === 'leave') badges.attendance = { value: 'L', label: 'On leave', tone: 'amber' };
    else if (row?.out_time || row?.check_out_at) badges.attendance = { value: '✓', label: 'Clocked out', tone: 'green' };
    else badges.attendance = { value: '!', label: 'Not clocked in', tone: 'amber' };
  }
  return badges;
}
