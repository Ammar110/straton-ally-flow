import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { officeApi, officeKeys } from './api';
import { AUTOSAVE_DELAY_MS, DB_ERRORS, LEASE_RENEW_MS, OfficeError, STATUS_POLL_MS, canEdit } from './lib';
import type { OpenedDocument } from './types';
import type { UniverHostHandle } from './univer/UniverHost';

export type SessionMode =
  /** This tab holds the edit lease. */
  | 'editing'
  /** Someone else is editing; this tab shows their saved versions. */
  | 'watching'
  /** The person can only view (role), or is on a phone. */
  | 'viewing';

export type SaveState = 'saved' | 'pending' | 'saving' | 'error' | 'conflict' | 'lost';

export interface LoadedContent {
  content: Record<string, unknown>;
  version: number;
  /** Changes whenever the editor must be rebuilt from new content. */
  key: number;
}

interface Options {
  doc: OpenedDocument;
  /** Phones never edit. */
  readOnlyDevice: boolean;
  myId: string | undefined;
}

/**
 * One open document: who edits, autosave, conflict detection and keeping
 * read-only views current. The database enforces all of it; this keeps the UI honest.
 */
export function useOfficeSession({ doc, readOnlyDevice, myId }: Options) {
  const queryClient = useQueryClient();
  const mayEdit = canEdit(doc.my_role) && !readOnlyDevice;
  const firstMode: SessionMode = !mayEdit ? 'viewing' : doc.editor_id && doc.editor_id !== myId ? 'watching' : 'editing';

  const [mode, setMode] = useState<SessionMode>(firstMode);
  const [editorId, setEditorId] = useState<string | null>(doc.editor_id);
  const [loaded, setLoaded] = useState<LoadedContent>({ content: doc.content, version: doc.version, key: 0 });
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(doc.updated_at);
  const [error, setError] = useState<string | null>(null);

  const hostRef = useRef<UniverHostHandle | null>(null);
  const baseVersion = useRef(doc.version);
  const lastSavedJson = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  const dirty = useRef(false);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const stateRef = useRef(saveState);
  stateRef.current = saveState;

  const reload = useCallback(async () => {
    const fresh = await officeApi.open(doc.id);
    baseVersion.current = fresh.version;
    lastSavedJson.current = null;
    dirty.current = false;
    setLoaded((prev) => ({ content: fresh.content, version: fresh.version, key: prev.key + 1 }));
    setEditorId(fresh.editor_id);
    setLastSavedAt(fresh.updated_at);
    setSaveState('saved');
    return fresh;
  }, [doc.id]);

  /** Saves now if there is anything new. `force` overwrites a newer saved version. */
  const save = useCallback(async (force = false): Promise<void> => {
    if (modeRef.current !== 'editing') return;
    if (saving.current) {
      await saving.current;
      if (!dirty.current && !force) return;
    }
    const run = (async () => {
      const snapshot = hostRef.current?.snapshot();
      if (!snapshot) return;
      const json = JSON.stringify(snapshot);
      dirty.current = false;
      if (json === lastSavedJson.current && !force) {
        setSaveState('saved');
        return;
      }
      setSaveState('saving');
      try {
        const version = await officeApi.save(doc.id, snapshot, force ? null : baseVersion.current);
        baseVersion.current = version;
        lastSavedJson.current = json;
        setLastSavedAt(new Date().toISOString());
        setError(null);
        setSaveState(dirty.current ? 'pending' : 'saved');
        void queryClient.invalidateQueries({ queryKey: officeKeys.list() });
      } catch (e) {
        dirty.current = true;
        const code = e instanceof OfficeError ? e.code : undefined;
        setError(e instanceof Error ? e.message : 'Saving failed');
        if (code === DB_ERRORS.conflict) setSaveState('conflict');
        else if (code === DB_ERRORS.locked || code === DB_ERRORS.missing || code === DB_ERRORS.denied) setSaveState('lost');
        else setSaveState('error');
      }
    })();
    saving.current = run;
    try { await run; } finally { if (saving.current === run) saving.current = null; }
  }, [doc.id, queryClient]);

  /** Called by the editor on every change that belongs in the snapshot. */
  const markDirty = useCallback(() => {
    if (modeRef.current !== 'editing') return;
    dirty.current = true;
    if (stateRef.current === 'conflict' || stateRef.current === 'lost') return;
    setSaveState('pending');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void save(); }, AUTOSAVE_DELAY_MS);
  }, [save]);

  // The baseline for "nothing changed" is what the editor produces right after loading.
  const onEditorReady = useCallback((handle: UniverHostHandle) => {
    hostRef.current = handle;
    // Univer may settle a few things (formula results) right after loading; take the baseline after that.
    setTimeout(() => {
      if (hostRef.current !== handle || dirty.current) return;
      const snapshot = handle.snapshot();
      if (snapshot) lastSavedJson.current = JSON.stringify(snapshot);
    }, 300);
  }, []);

  // Keep the edit lease while editing.
  useEffect(() => {
    if (mode !== 'editing') return;
    let stopped = false;
    const claim = async () => {
      try {
        const result = await officeApi.claimEdit(doc.id);
        if (stopped) return;
        setEditorId(result.editor_id);
        if (!result.granted) {
          // Only happens when this tab's lease ran out (computer asleep) and someone else took over.
          if (dirty.current) setSaveState('lost');
          else setMode('watching');
        } else if (result.version !== baseVersion.current && !dirty.current && stateRef.current === 'saved' && lastSavedJson.current !== null) {
          // Someone saved while this tab had lost its lease and nothing here changed since: show theirs.
          void reload();
        }
      } catch (e) {
        if (!stopped && e instanceof OfficeError && (e.code === DB_ERRORS.denied || e.code === DB_ERRORS.missing)) setMode('viewing');
      }
    };
    void claim();
    const interval = setInterval(claim, LEASE_RENEW_MS);
    return () => {
      stopped = true;
      clearInterval(interval);
    };
  }, [mode, doc.id, reload]);

  // Read-only views follow new versions and notice when the document becomes free.
  useEffect(() => {
    if (mode === 'editing') return;
    let stopped = false;
    const poll = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const status = await officeApi.status(doc.id);
        if (stopped) return;
        setEditorId(status.editor_id);
        if (status.version !== baseVersion.current) await reload();
      } catch {
        /* the next poll tries again */
      }
    };
    const interval = setInterval(poll, STATUS_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(interval);
    };
  }, [mode, doc.id, reload]);

  // Leaving the page: save what's left and hand the document back.
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (modeRef.current === 'editing' && (dirty.current || stateRef.current === 'saving' || stateRef.current === 'pending')) {
        void save();
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      if (timer.current) clearTimeout(timer.current);
      if (modeRef.current === 'editing') {
        const pending = dirty.current ? save() : Promise.resolve();
        void pending.finally(() => officeApi.releaseEdit(doc.id).catch(() => undefined));
      }
    };
  }, [doc.id, save]);

  // The window crossed the phone width: a phone stops editing (saving first and
  // handing the lease back); a wider window can edit again.
  const firstDevice = useRef(readOnlyDevice);
  useEffect(() => {
    if (firstDevice.current === readOnlyDevice) return;
    firstDevice.current = readOnlyDevice;
    if (readOnlyDevice) {
      if (modeRef.current !== 'editing') { setMode('viewing'); return; }
      if (timer.current) clearTimeout(timer.current);
      const pending = dirty.current ? save() : Promise.resolve();
      void pending.finally(() => {
        setMode('viewing');
        void officeApi.releaseEdit(doc.id).catch(() => undefined);
      });
    } else if (canEdit(doc.my_role) && modeRef.current === 'viewing') {
      // The status poll and "Start editing" take it from here.
      setMode('watching');
    }
  }, [readOnlyDevice, doc.id, doc.my_role, save]);

  /** Watching -> editing once the other person is done. */
  const startEditing = useCallback(async () => {
    const result = await officeApi.claimEdit(doc.id);
    setEditorId(result.editor_id);
    if (!result.granted) return false;
    if (result.version !== baseVersion.current) await reload();
    setLoaded((prev) => ({ ...prev, key: prev.key + 1 }));
    setMode('editing');
    return true;
  }, [doc.id, reload]);

  /** After a conflict: throw away this tab's changes and show what is saved. */
  const discardMine = useCallback(async () => {
    const fresh = await reload();
    setMode(fresh.editor_id && fresh.editor_id !== myId ? 'watching' : mayEdit ? 'editing' : 'viewing');
  }, [reload, myId, mayEdit]);

  /** After a conflict: save this tab's version over the newer one. */
  const keepMine = useCallback(async () => {
    setSaveState('pending');
    await save(true);
  }, [save]);

  return {
    host: hostRef,
    mode,
    editorId,
    loaded,
    saveState,
    lastSavedAt,
    error,
    mayEdit,
    markDirty,
    onEditorReady,
    saveNow: save,
    startEditing,
    discardMine,
    keepMine,
    reload,
  };
}
