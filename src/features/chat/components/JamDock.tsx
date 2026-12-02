import { Component, lazy, Suspense, useEffect, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/useAuth';
import { expandJam, leaveJam, useJam } from '../jam-store';
import { useChatRealtime } from '../useChatRealtime';

const JamSession = lazy(() => import('../Jam').then((module) => ({ default: module.JamSession })));

/** Holds the Jam on every page of Flow, so moving between pages does not end it. */
export function JamDock() {
  const { user } = useAuth();
  const jam = useJam();
  const { pathname } = useLocation();
  const target = jam?.target;

  // A click on a notification, or the Back button: show what was opened.
  const shownPath = useRef(pathname);
  useEffect(() => {
    if (shownPath.current === pathname) return;
    shownPath.current = pathname;
    expandJam(false);
  }, [pathname]);

  const signedIn = Boolean(user);
  useEffect(() => {
    if (!signedIn && target) leaveJam(target);
  }, [signedIn, target]);

  const connected = Boolean(jam?.connected);
  useEffect(() => {
    if (!connected) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [connected]);

  if (!user || !jam) return null;
  const inChat = pathname === '/chat' || pathname.startsWith('/chat/');
  return (
    <JamBoundary key={jam.target.channelId} onFail={() => leaveJam(jam.target)}>
      {/* The chat page receives messages itself. Elsewhere the chat inside the Jam needs them. */}
      {inChat ? null : <JamRealtime />}
      <Suspense
        fallback={
          <div className="fixed inset-0 z-[60] flex items-center justify-center gap-2 bg-background/90 text-sm text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
            Opening Jam…
          </div>
        }
      >
        <JamSession target={jam.target} expanded={jam.expanded} />
      </Suspense>
    </JamBoundary>
  );
}

function JamRealtime() {
  useChatRealtime('jam');
  return null;
}

/** A problem in the Jam, or an old tab after an update, must not take all of Flow down. */
class JamBoundary extends Component<{ children: ReactNode; onFail: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error(error);
    toast.error('The Jam could not be shown. Reload Flow and join again.');
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}
