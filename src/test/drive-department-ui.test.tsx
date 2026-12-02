import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Drive } from '@/features/drive/types';

let currentRole: 'admin' | 'manager' | 'member' = 'admin';
let currentDrive: Drive | undefined;

vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({ role: currentRole, can: () => currentRole === 'admin', user: { id: 'u1', accessRole: currentRole } }),
}));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'u1', accessRole: currentRole }, session: null }),
}));
vi.mock('@/features/chat/api', () => ({
  useDirectory: () => ({ byId: new Map(), people: [] }),
}));
vi.mock('@/features/drive/api', () => ({
  driveKeys: { drives: () => ['drive', 'drives'] },
  useDrive: () => ({ drive: currentDrive, isLoading: false, isError: false, refetch: vi.fn() }),
  useDriveStatus: () => ({ data: { enabled: true, connected: true, maxFileBytes: 1000, chunkBytes: 100 }, isError: false, refetch: vi.fn() }),
  useFolders: () => ({ data: [], isLoading: false, isError: false, isSuccess: true, isFetching: false }),
  useFiles: () => ({ data: [], isLoading: false, isError: false }),
  useFolderSizes: () => ({ data: new Map() }),
  useNotes: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useNoteSearch: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useNotePreviews: () => ({ data: [] }),
  useTrash: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
  useMembers: () => ({ data: [] }),
  useShares: () => ({ data: [] }),
  useItemMutations: () => ({
    createFolder: { mutateAsync: vi.fn(), isPending: false },
    rename: { mutateAsync: vi.fn(), isPending: false },
    move: { mutateAsync: vi.fn(), isPending: false },
    trash: { mutate: vi.fn(), isPending: false },
    restore: { mutate: vi.fn(), isPending: false },
  }),
  useNoteMutations: () => ({ save: { mutate: vi.fn(), isPending: false }, remove: { mutateAsync: vi.fn(), isPending: false } }),
  useEmptyTrash: () => ({ mutate: vi.fn(), isPending: false }),
  useUnlockDrive: () => ({ mutate: vi.fn(), isPending: false }),
  useLockDrive: () => ({ mutate: vi.fn(), isPending: false }),
  useDrivePasswordMutations: () => ({
    setPassword: { mutate: vi.fn(), isPending: false },
    removePassword: { mutate: vi.fn(), isPending: false },
  }),
  useDriveMutations: () => ({
    update: { mutate: vi.fn(), isPending: false },
    remove: { mutateAsync: vi.fn(), isPending: false },
    addMembers: { mutate: vi.fn(), isPending: false },
    setRole: { mutate: vi.fn(), isPending: false },
    removeMember: { mutate: vi.fn(), isPending: false },
  }),
  useCreateDrive: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useShareMutations: () => ({ create: { mutateAsync: vi.fn(), isPending: false }, revoke: { mutate: vi.fn(), isPending: false } }),
}));

const { DriveSettingsDialog } = await import('@/features/drive/components/dialogs');
const { default: DrivePage } = await import('@/features/drive/DrivePage');
const { default: DriveNotesPage } = await import('@/features/drive/NotesPage');
const { default: DriveTrashPage } = await import('@/features/drive/TrashPage');

const makeDrive = (over: Partial<Drive> = {}): Drive => ({
  id: 'd1',
  name: 'Engineering',
  description: null,
  is_company: false,
  default_role: 'none',
  my_role: 'manager',
  file_count: 0,
  size_bytes: 0,
  updated_at: '2026-01-01T00:00:00Z',
  department_id: 'dept-1',
  password_scope: null,
  locked: false,
  unlocked_until: null,
  ...over,
});

function wrap(ui: React.ReactNode, route = '/drive/d1') {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/drive/:driveId" element={ui} />
          <Route path="/drive/:driveId/notes" element={ui} />
          <Route path="/drive/:driveId/trash" element={ui} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('department drive UI permissions and passwords', () => {
  beforeEach(() => {
    currentRole = 'admin';
    currentDrive = makeDrive();
  });

  it('shows the Security password tab only to admins on department drives', () => {
    const first = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <DriveSettingsDialog drive={makeDrive()} onClose={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('tab', { name: 'Security' })).toBeInTheDocument();
    first.unmount();

    currentRole = 'manager';
    const mgr = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <DriveSettingsDialog drive={makeDrive()} onClose={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('tab', { name: 'Security' })).not.toBeInTheDocument();
    mgr.unmount();

    currentRole = 'admin';
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <DriveSettingsDialog drive={makeDrive({ department_id: null })} onClose={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('tab', { name: 'Security' })).not.toBeInTheDocument();
  });

  it('prompts for password across browse, notes, and trash when open-locked, and shows edit banner when edit-locked', () => {
    currentDrive = makeDrive({ my_role: null, locked: true, password_scope: 'open' });
    const browse = wrap(<DrivePage />, '/drive/d1');
    expect(screen.getByText('Engineering is password protected')).toBeInTheDocument();
    browse.unmount();

    const notes = wrap(<DriveNotesPage />, '/drive/d1/notes');
    expect(screen.getByText('Engineering is password protected')).toBeInTheDocument();
    notes.unmount();

    const trash = wrap(<DriveTrashPage />, '/drive/d1/trash');
    expect(screen.getByText('Engineering is password protected')).toBeInTheDocument();
    trash.unmount();

    currentDrive = makeDrive({ my_role: 'viewer', locked: true, password_scope: 'edit' });
    wrap(<DrivePage />, '/drive/d1');
    expect(screen.getByText(/Viewing is available\. Enter the department password to edit:/)).toBeInTheDocument();
  });
});
