import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { LogOut, Settings, UserRound } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { StatusDialog, StatusMenuItems } from '@/features/chat/components/StatusMenu';
import { InJamMark, PRESENCE_LABEL, PresenceDot, usePresence } from '@/features/chat/presence';
import { useAuth } from '@/hooks/useAuth';
import { signOut } from '@/lib/auth';
import { roleLabel } from '@/lib/permissions';
import { getSettingsHref } from './nav';

export function initials(name: string | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export function UserMenu({ side = 'right' }: { side?: 'right' | 'bottom' }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const presence = usePresence(user?.id);
  const [editing, setEditing] = useState(false);
  if (!user) return null;

  const handleSignOut = async () => {
    await signOut();
    navigate('/login', { replace: true });
  };

  return (
    <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Account menu"
          className="relative rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Avatar className="h-8 w-8">
            {user.avatarUrl ? <AvatarImage src={user.avatarUrl} alt="" /> : null}
            <AvatarFallback className="bg-primary text-[11px] font-semibold text-primary-foreground">
              {initials(user.fullName)}
            </AvatarFallback>
          </Avatar>
          <PresenceDot userId={user.id} className="absolute -bottom-0.5 -right-0.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side={side} align="end" className="w-60">
        <DropdownMenuLabel className="font-normal">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-sm font-medium"><InJamMark userId={user.id} /><span className="truncate">{user.fullName}</span></p>
              <p className="truncate text-xs text-muted-foreground">{user.email}</p>
              <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground"><PresenceDot userId={user.id} /> {PRESENCE_LABEL[presence]}</p>
            </div>
            <Badge variant="secondary" className="shrink-0 text-[10px]">
              {roleLabel(user.accessRole)}
            </Badge>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <StatusMenuItems onEdit={() => setEditing(true)} />
        {user.accessRole === 'admin' ? <DropdownMenuItem asChild><Link to="/admin/profile" className="cursor-pointer"><UserRound className="mr-2 h-4 w-4" />Profile</Link></DropdownMenuItem> : null}
        <DropdownMenuItem asChild>
          <Link to={getSettingsHref(user)} className="cursor-pointer">
            <Settings className="mr-2 h-4 w-4" />
            Settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void handleSignOut()} className="cursor-pointer text-destructive focus:text-destructive">
          <LogOut className="mr-2 h-4 w-4" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    {editing ? <StatusDialog onClose={() => setEditing(false)} /> : null}
    </>
  );
}
