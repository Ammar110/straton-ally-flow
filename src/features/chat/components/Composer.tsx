import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type ComponentProps,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { AlertCircle, AtSign, BarChart3, Bold, Check, ChevronDown, Code2, HardDrive, Italic, Link2, List, ListOrdered, Mic, Paperclip, Pilcrow, Plus, RotateCw, SendHorizontal, Smile, SquareCode, SquareSlash, Strikethrough, TextQuote, Underline, Video, X } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { format, addHours } from 'date-fns';
import { formatBytes, namesToTokens, QUICK_EMOJI, splitComposerMentions, tokensToNames } from '../format';
import { formatLink, formatSelection, type FormatAction, type FormatResult } from '../composer-format';
import { useCancelScheduledMessage, useScheduleMessage, useScheduledMessages } from '../api';
import type { ChatMessage, DirectoryPerson } from '../types';
import { PersonAvatar } from './PersonAvatar';
import { InJamMark } from '../presence';
import { cancelUpload, retryUpload, startUpload, useUploads, type ChatUpload } from '../chat-outbox';
import { VideoRecordingPanel, VoiceRecordingPanel } from './RecordingPanel';
import { AttachFromDriveDialog } from './AttachFromDriveDialog';
import { clearDraft, readDraft, saveDraft } from '../drafts';

/** Pseudo-person so "@assistant" shows up in mention suggestions. Never stored as a mention token. */
const ASSISTANT_PERSON: DirectoryPerson = {
  user_id: 'assistant',
  full_name: 'Assistant',
  email: 'assistant',
  avatar_url: null,
  designation: 'AI · summaries, tasks',
  status: 'active',
};

const MENTION_QUERY = /(^|\s)@([^\s@][^@\n]{0,30})?$/;

export interface ComposerHandle {
  addFiles: (list: FileList | File[]) => void;
  focus: () => void;
}

export interface ComposerSubmit {
  body: string;
  mentions: string[];
  files: File[];
  /**
   * The same files, already uploading (with a channelId). Send the message with
   * queueMessage: it waits for them by itself, and the composer is free at once.
   */
  uploads: ChatUpload[];
  onUploadProgress?: (fileName: string, percent: number) => void;
}

interface ComposerProps {
  people: DirectoryPerson[];
  placeholder: string;
  onSubmit: (value: ComposerSubmit) => Promise<unknown> | void;
  initialText?: string;
  initialPicked?: DirectoryPerson[];
  allowFiles?: boolean;
  autoFocus?: boolean;
  onCancel?: () => void;
  submitLabel?: string;
  compact?: boolean;
  channelId?: string;
  parentId?: string | null;
  maxFileBytes?: number;
  /** Whose draft this box keeps while the conversation is left. No user, no draft. */
  draftUserId?: string;
  onTypingChange?: (active: boolean) => void;
  onRecordingChange?: (kind: 'audio' | 'video' | null) => void;
  /** Shown in the empty box instead of the placeholder, which stays the accessible name. */
  placeholderHint?: string;
  onCreatePoll?: () => void;
  replyingTo?: ChatMessage | null;
  onCancelReply?: () => void;
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer({
  people,
  placeholder,
  onSubmit,
  initialText = '',
  initialPicked = [],
  allowFiles = true,
  autoFocus = true,
  onCancel,
  submitLabel = 'Send',
  compact,
  channelId,
  parentId,
  maxFileBytes = Infinity,
  draftUserId,
  onTypingChange,
  onRecordingChange,
  placeholderHint,
  onCreatePoll,
  replyingTo,
  onCancelReply,
}, ref) {
  // A half-written message survives leaving the conversation.
  const draftScope = channelId && draftUserId && !onCancel ? { userId: draftUserId, channelId } : null;
  const [text, setText] = useState(() => initialText || (draftScope ? readDraft(draftScope.userId, draftScope.channelId) : ''));
  const [driveOpen, setDriveOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [picked, setPicked] = useState(() => new Map(initialPicked.map((p) => [p.user_id, p])));
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);
  const [showToolbar, setShowToolbar] = useState(() => !compact && !parentId && window.innerWidth >= 640);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [sendAt, setSendAt] = useState(() => format(addHours(new Date(), 1), "yyyy-MM-dd'T'HH:mm"));
  const [recording, setRecording] = useState<'audio' | 'video' | null>(null);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [previewStream, setPreviewStream] = useState<MediaStream | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{ fileName: string; percent: number } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mentionOverlayRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const selectionRef = useRef({ start: 0, end: 0 });
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const discardRecordingRef = useRef(false);
  const recordingChangeRef = useRef(onRecordingChange);
  recordingChangeRef.current = onRecordingChange;
  // Files start uploading when they are attached, not when the message is sent.
  const uploadsRef = useRef(new Map<File, ChatUpload>());
  const uploadEarly = Boolean(channelId && allowFiles);
  const attached = useUploads(files.map((file) => uploadsRef.current.get(file)).filter((u): u is ChatUpload => Boolean(u)));
  const scheduled = useScheduledMessages(channelId, parentId);
  const scheduleMessage = useScheduleMessage();
  const cancelScheduled = useCancelScheduledMessage();

  useEffect(() => {
    if (!recording) return;
    const started = Date.now();
    const timer = window.setInterval(() => setRecordingSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [recording]);

  useEffect(() => () => {
    if (recorderRef.current?.state === 'recording') {
      recorderRef.current.onstop = null;
      recorderRef.current.stop();
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    recordingChangeRef.current?.(null);
    // Attached but never sent.
    uploadsRef.current.forEach(cancelUpload);
  }, []);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  // Keep the draft for this conversation while typing; editing a message is not a draft.
  useEffect(() => {
    if (!channelId || !draftUserId || onCancel) return;
    const timer = window.setTimeout(() => saveDraft(draftUserId, channelId, text), 250);
    return () => window.clearTimeout(timer);
  }, [text, channelId, draftUserId, onCancel]);

  useEffect(() => {
    if (autoFocus) textareaRef.current?.focus();
  }, [autoFocus]);

  const suggestions = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    const matches = people.filter((p) => p.full_name.toLowerCase().includes(q) || p.email.toLowerCase().startsWith(q)).slice(0, 6);
    return 'assistant'.startsWith(q) ? [ASSISTANT_PERSON, ...matches].slice(0, 6) : matches;
  }, [mentionQuery, people]);

  const mentionPeople = useMemo(() => {
    const counts = new Map<string, number>();
    for (const person of people) {
      const name = person.full_name.trim().toLocaleLowerCase();
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const candidates = new Map(people.filter((person) => counts.get(person.full_name.trim().toLocaleLowerCase()) === 1).map((person) => [person.user_id, person]));
    for (const [id, person] of picked) candidates.set(id, person);
    return candidates;
  }, [people, picked]);
  const mentionParts = useMemo(() => splitComposerMentions(text, mentionPeople), [text, mentionPeople]);
  const showMentionOverlay = mentionParts.some((part) => part.mention);

  const updateMentionQuery = (value: string, caret: number) => {
    const match = value.slice(0, caret).match(MENTION_QUERY);
    setMentionQuery(match ? match[2] ?? '' : null);
    setMentionIndex(0);
  };

  const insertAtCaret = (insert: string, replaceBack = 0) => {
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? text.length;
    const next = text.slice(0, caret - replaceBack) + insert + text.slice(caret);
    setText(next);
    const pos = caret - replaceBack + insert.length;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  };

  const pickMention = (person: DirectoryPerson) => {
    const typed = (mentionQuery ?? '').length + 1; // include "@"
    if (person.user_id === ASSISTANT_PERSON.user_id) {
      insertAtCaret('@assistant ', typed);
      setMentionQuery(null);
      return;
    }
    insertAtCaret(`@${person.full_name} `, typed);
    setPicked((prev) => new Map(prev).set(person.user_id, person));
    setMentionQuery(null);
  };

  const addFiles = (list: FileList | File[]) => {
    const next: File[] = [];
    for (const file of Array.from(list)) {
      if (file.size === 0) {
        toast.error(`${file.name} is empty`);
        continue;
      }
      if (Number.isFinite(maxFileBytes) && file.size > maxFileBytes) {
        toast.error(`${file.name} is larger than ${formatBytes(maxFileBytes)}`);
        continue;
      }
      next.push(file);
    }
    if (next.length > 0) {
      setFiles((prev) => {
        const kept = [...prev, ...next].slice(0, 10);
        if (uploadEarly && channelId) {
          for (const file of kept) if (!uploadsRef.current.has(file)) uploadsRef.current.set(file, startUpload(channelId, file));
        }
        return kept;
      });
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  };

  useImperativeHandle(ref, () => ({ addFiles, focus: () => textareaRef.current?.focus() }));

  const applyResult = (result: FormatResult) => {
    setText(result.text);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(result.start, result.end);
    });
  };

  const applyFormat = (action: FormatAction) => {
    const el = textareaRef.current;
    applyResult(formatSelection(text, el?.selectionStart ?? text.length, el?.selectionEnd ?? text.length, action));
  };

  const openLink = () => {
    const el = textareaRef.current;
    selectionRef.current = { start: el?.selectionStart ?? text.length, end: el?.selectionEnd ?? text.length };
    setLinkUrl('https://');
    setLinkOpen(true);
  };

  const insertLink = () => {
    try {
      const { start, end } = selectionRef.current;
      applyResult(formatLink(text, start, end, linkUrl));
      setLinkOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Invalid link');
    }
  };

  const startRecording = async (kind: 'audio' | 'video') => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast.error('Recording is not available in this browser');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia(kind === 'video' ? { audio: true, video: true } : { audio: true });
      const candidates = kind === 'video' ? ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'] : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
      const mimeType = candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate));
      const recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        ...(kind === 'video' ? { videoBitsPerSecond: 1_000_000, audioBitsPerSecond: 96_000 } : {}),
      });
      streamRef.current = stream;
      recorderRef.current = recorder;
      chunksRef.current = [];
      discardRecordingRef.current = false;
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunksRef.current.push(event.data);
        if (Number.isFinite(maxFileBytes) && chunksRef.current.reduce((total, chunk) => total + chunk.size, 0) > maxFileBytes) {
          discardRecordingRef.current = true;
          toast.error(`Recording reached the ${formatBytes(maxFileBytes)} attachment limit`);
          if (recorder.state === 'recording') recorder.stop();
        }
      };
      recorder.onerror = () => {
        discardRecordingRef.current = true;
        toast.error('The recording stopped unexpectedly. Please try again.');
        if (recorder.state === 'recording') recorder.stop();
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        setPreviewStream(null);
        onRecordingChange?.(null);
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType });
        if (!discardRecordingRef.current && blob.size > 0) {
          const extension = recorder.mimeType.includes('mp4') ? 'mp4' : 'webm';
          addFiles([new File([blob], `${kind}-clip-${Date.now()}.${extension}`, { type: recorder.mimeType })]);
        }
        recorderRef.current = null;
        streamRef.current = null;
        chunksRef.current = [];
        setRecording(null);
      };
      recorder.start(1000);
      setRecording(kind);
      setPreviewStream(stream);
      setRecordingSeconds(0);
      onTypingChange?.(false);
      onRecordingChange?.(kind);
    } catch (error) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      recorderRef.current = null;
      setPreviewStream(null);
      onRecordingChange?.(null);
      toast.error(error instanceof Error ? error.message : 'Could not start recording');
    }
  };

  const stopRecording = (discard = false) => {
    discardRecordingRef.current = discard;
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  };

  const schedule = async () => {
    if (!channelId || !text.trim() || files.length > 0) return;
    const date = new Date(sendAt);
    if (Number.isNaN(date.getTime()) || date.getTime() <= Date.now() + 60_000) {
      toast.error('Choose a time at least one minute from now');
      return;
    }
    const { body, mentions } = namesToTokens(text.trim(), mentionPeople);
    try {
      await scheduleMessage.mutateAsync({ channelId, parentId, body, mentions, sendAt: date.toISOString() });
      onTypingChange?.(false);
      setText('');
      setPicked(new Map());
      setScheduleOpen(false);
      toast.success(`Message scheduled for ${format(date, 'd MMM, h:mm a')}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not schedule message');
    }
  };

  const openSchedule = () => {
    if (new Date(sendAt).getTime() <= Date.now() + 60_000) {
      setSendAt(format(addHours(new Date(), 1), "yyyy-MM-dd'T'HH:mm"));
    }
    void scheduled.refetch();
    setScheduleOpen(true);
  };

  const removeFile = (index: number) => {
    const file = files[index];
    const upload = file && uploadsRef.current.get(file);
    if (upload) cancelUpload(upload);
    uploadsRef.current.delete(file);
    setFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const submit = async () => {
    const trimmed = text.trim();
    if ((!trimmed && files.length === 0) || sending || recording || attached.some((u) => u.status === 'failed')) return;
    onTypingChange?.(false);
    const { body, mentions } = namesToTokens(trimmed, mentionPeople);
    const pendingFiles = files;
    const uploads = pendingFiles.map((file) => uploadsRef.current.get(file)).filter((u): u is ChatUpload => Boolean(u));
    const queued = uploads.length > 0 && uploads.length === pendingFiles.length;
    // The message waits for its files elsewhere; these are no longer the composer's to cancel.
    if (queued) pendingFiles.forEach((file) => uploadsRef.current.delete(file));
    setSending(true);
    if (pendingFiles.length > 0 && !queued) setUploadProgress({ fileName: pendingFiles[0].name, percent: 0 });
    // Clear immediately so sending feels instant; restore on failure.
    setText('');
    setFiles([]);
    try {
      await onSubmit({ body, mentions, files: pendingFiles, uploads: queued ? uploads : [], onUploadProgress: (fileName, percent) => setUploadProgress({ fileName, percent }) });
      if (draftScope) clearDraft(draftScope.userId, draftScope.channelId);
      setPicked(new Map());
    } catch (error) {
      setText(trimmed);
      if (queued) pendingFiles.forEach((file, i) => uploadsRef.current.set(file, uploads[i]));
      setFiles(pendingFiles);
      toast.error(error instanceof Error ? error.message : 'Message not sent');
    } finally {
      setSending(false);
      setUploadProgress(null);
      textareaRef.current?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey) {
      const action = ({ b: 'bold', i: 'italic', u: 'underline' } as const)[event.key.toLowerCase() as 'b' | 'i' | 'u'];
      if (action) {
        event.preventDefault();
        applyFormat(action);
        return;
      }
    }
    if (suggestions.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        setMentionIndex((i) => (i + delta + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        pickMention(suggestions[mentionIndex]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMentionQuery(null);
        return;
      }
    }
    if (event.key === 'Escape' && onCancel) {
      event.preventDefault();
      onCancel();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!allowFiles) return;
    if (event.clipboardData.files.length > 0) {
      event.preventDefault();
      addFiles(event.clipboardData.files);
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!allowFiles) return;
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length > 0) addFiles(event.dataTransfer.files);
  };

  const failedUpload = attached.some((u) => u.status === 'failed');
  const canSend = (text.trim().length > 0 || files.length > 0) && !sending && !recording && !failedUpload;

  return (
    <div
      className={cn(
        'relative rounded-lg border border-border bg-card shadow-soft transition-colors focus-within:border-ring/60',
        dragging && 'border-primary bg-primary/5',
      )}
      onDragOver={(e) => {
        if (!allowFiles) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      {replyingTo ? <div className="flex items-start gap-2 border-b border-border bg-primary/5 px-3 py-2"><div className="min-w-0 flex-1 border-l-[3px] border-primary pl-2"><p className="text-xs font-semibold text-primary">Replying to {people.find((person) => person.user_id === replyingTo.user_id)?.full_name ?? 'Former member'}</p><p className="truncate text-xs text-muted-foreground">{replyingTo.body || 'Attachment'}</p></div><button type="button" onClick={onCancelReply} aria-label="Cancel reply" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-4 w-4" /></button></div> : null}
      {suggestions.length > 0 ? (
        <div
          role="listbox"
          aria-label="Mention someone"
          className="absolute bottom-full left-2 z-20 mb-1 w-72 overflow-hidden rounded-md border border-border bg-popover p-1 shadow-md"
        >
          {suggestions.map((person, index) => (
            <button
              key={person.user_id}
              type="button"
              role="option"
              aria-selected={index === mentionIndex}
              onMouseDown={(e) => {
                e.preventDefault();
                pickMention(person);
              }}
              onMouseEnter={() => setMentionIndex(index)}
              className={cn(
                'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px]',
                index === mentionIndex && 'bg-accent text-accent-foreground',
              )}
            >
              <PersonAvatar tinted person={person} assistant={person.user_id === ASSISTANT_PERSON.user_id} className="h-5 w-5 rounded" />
              <InJamMark userId={person.user_id} />
              <span className="truncate font-medium">{person.full_name}</span>
              <span className="ml-auto truncate text-[11px] text-muted-foreground">{person.designation}</span>
            </button>
          ))}
        </div>
      ) : null}

      {showToolbar ? (
        <div role="toolbar" aria-label="Message formatting" className="flex items-center gap-0.5 overflow-x-auto border-b border-border/70 px-1.5 py-1 [scrollbar-width:none]">
          <ComposerIconButton label="Bold (Ctrl+B)" onClick={() => applyFormat('bold')}><Bold className="h-4 w-4" /></ComposerIconButton>
          <ComposerIconButton label="Italic (Ctrl+I)" onClick={() => applyFormat('italic')}><Italic className="h-4 w-4" /></ComposerIconButton>
          <ComposerIconButton label="Underline (Ctrl+U)" onClick={() => applyFormat('underline')}><Underline className="h-4 w-4" /></ComposerIconButton>
          <ComposerIconButton label="Strikethrough" onClick={() => applyFormat('strike')}><Strikethrough className="h-4 w-4" /></ComposerIconButton>
          <DropdownMenu>
              <DropdownMenuTrigger asChild><ComposerIconButton label="Text style" className="flex h-7 w-10 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><Pilcrow className="h-4 w-4" /><ChevronDown className="h-3 w-3" /></ComposerIconButton></DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => applyFormat('paragraph')}>Paragraph</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => applyFormat('heading1')}>Heading</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => applyFormat('heading2')}>Subheading</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <span className="mx-1 h-4 w-px shrink-0 bg-border" />
          <ComposerIconButton label="Insert link" onClick={openLink}><Link2 className="h-4 w-4" /></ComposerIconButton>
          <ComposerIconButton label="Numbered list" onClick={() => applyFormat('number')}><ListOrdered className="h-4 w-4" /></ComposerIconButton>
          <ComposerIconButton label="Bulleted list" onClick={() => applyFormat('bullet')}><List className="h-4 w-4" /></ComposerIconButton>
          <span className="mx-1 h-4 w-px shrink-0 bg-border" />
          <ComposerIconButton label="Quote" onClick={() => applyFormat('quote')}><TextQuote className="h-4 w-4" /></ComposerIconButton>
          <ComposerIconButton label="Inline code" onClick={() => applyFormat('code')}><Code2 className="h-4 w-4" /></ComposerIconButton>
          <ComposerIconButton label="Code block" onClick={() => applyFormat('codeBlock')}><SquareCode className="h-4 w-4" /></ComposerIconButton>
        </div>
      ) : null}

      {files.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 border-b border-border px-2 pb-2 pt-2">
          {files.map((file, index) => {
            const upload = uploadsRef.current.get(file);
            const percent = Math.round((upload?.progress ?? 0) * 100);
            return (
              <span
                key={`${file.name}-${index}`}
                className={cn(
                  'relative flex max-w-[240px] items-center gap-1.5 overflow-hidden rounded-md border bg-muted/50 py-1 pl-2 pr-1 text-[12px]',
                  upload?.status === 'failed' ? 'border-destructive/50 bg-destructive/5' : 'border-border',
                )}
                title={upload?.status === 'failed' ? upload.error : undefined}
              >
                {upload?.status === 'failed' ? (
                  <AlertCircle className="h-3 w-3 shrink-0 text-destructive" aria-hidden />
                ) : upload?.status === 'done' ? (
                  <Check className="h-3 w-3 shrink-0 text-emerald-600" aria-hidden />
                ) : (
                  <Paperclip className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className="truncate">{file.name}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {upload?.status === 'uploading' ? `${percent}%` : upload?.status === 'failed' ? 'Failed' : formatBytes(file.size)}
                </span>
                {upload?.status === 'failed' ? (
                  <button type="button" aria-label={`Upload ${file.name} again`} onClick={() => retryUpload(upload)} className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground">
                    <RotateCw className="h-3 w-3" />
                  </button>
                ) : null}
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => removeFile(index)}
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
                {upload?.status === 'uploading' ? (
                  <span
                    role="progressbar"
                    aria-label={`Uploading ${file.name}`}
                    aria-valuenow={percent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="absolute inset-x-0 bottom-0 h-0.5 bg-primary/15"
                  >
                    <span className="block h-full bg-primary transition-[width] duration-200" style={{ width: `${percent}%` }} />
                  </span>
                ) : null}
              </span>
            );
          })}
        </div>
      ) : null}

      {files.some((file) => file.type.startsWith('video/')) ? (
        <div className="flex flex-wrap gap-2 border-b border-border px-2 py-2" aria-label="Video clips ready to send">
          {files.filter((file) => file.type.startsWith('video/')).map((file, index) => (
            <VideoClipPreview key={`${file.name}-${index}`} file={file} />
          ))}
        </div>
      ) : null}

      <div className="relative">
        {showMentionOverlay ? (
          <div
            ref={mentionOverlayRef}
            aria-hidden="true"
            className={cn('pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words px-3 text-[14px] leading-relaxed text-foreground', compact ? 'py-2' : 'py-2.5')}
          >
            {mentionParts.map((part, index) => part.mention
              ? <span key={index} className="rounded bg-primary/15 text-primary [box-decoration-break:clone]">{part.text}</span>
              : <span key={index}>{part.text}</span>)}
            {'\u200b'}
          </div>
        ) : null}
        <textarea
          ref={textareaRef}
          value={text}
          rows={1}
          placeholder={placeholderHint ?? placeholder}
          aria-label={placeholder}
          onChange={(e) => {
            setText(e.target.value);
            updateMentionQuery(e.target.value, e.target.selectionStart);
            onTypingChange?.(Boolean(e.target.value.trim()));
          }}
          onKeyDown={onKeyDown}
          onScroll={(event) => { if (mentionOverlayRef.current) mentionOverlayRef.current.scrollTop = event.currentTarget.scrollTop; }}
          onPaste={onPaste}
          onBlur={() => {
            onTypingChange?.(false);
            setTimeout(() => { if (document.activeElement !== textareaRef.current) setMentionQuery(null); }, 150);
          }}
          className={cn(
            'relative block w-full resize-none bg-transparent px-3 text-[14px] leading-relaxed outline-none placeholder:text-muted-foreground',
            showMentionOverlay && 'text-transparent caret-foreground selection:bg-primary/25 selection:text-foreground',
            compact ? 'py-2' : 'py-2.5',
          )}
        />
      </div>

      {recording === 'video' && previewStream ? (
        <VideoRecordingPanel stream={previewStream} seconds={recordingSeconds} onStop={() => stopRecording()} onDiscard={() => stopRecording(true)} />
      ) : recording ? (
        <VoiceRecordingPanel stream={previewStream} seconds={recordingSeconds} onStop={() => stopRecording()} onDiscard={() => stopRecording(true)} />
      ) : null}

      {uploadProgress ? (
        <div className="mx-2 mb-2 space-y-1.5 rounded-md bg-primary/5 px-3 py-2 text-[12px]" role="status">
          <div className="flex justify-between gap-3"><span className="truncate">Uploading {uploadProgress.fileName}</span><span className="tabular-nums">{uploadProgress.percent}%</span></div>
          <div className="h-1.5 overflow-hidden rounded-full bg-primary/15"><div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${uploadProgress.percent}%` }} /></div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-0.5 gap-y-1 px-1.5 pb-1.5">
        {allowFiles ? (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild><ComposerIconButton label="Add attachment"><Plus className="h-4 w-4" /></ComposerIconButton></DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="top">
                <DropdownMenuItem onSelect={() => { if (fileInputRef.current) { fileInputRef.current.accept = ''; fileInputRef.current.click(); } }}><Paperclip className="mr-2 h-4 w-4" />Upload a file</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => { if (fileInputRef.current) { fileInputRef.current.accept = 'image/*'; fileInputRef.current.click(); } }}>Upload an image</DropdownMenuItem>
                {onCreatePoll ? <DropdownMenuItem onSelect={onCreatePoll}><BarChart3 className="mr-2 h-4 w-4" /> Create a poll</DropdownMenuItem> : null}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setDriveOpen(true)}><HardDrive className="mr-2 h-4 w-4" />Link a file from Drive</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : null}
        <ComposerIconButton label={showToolbar ? 'Hide formatting' : 'Show formatting'} aria-pressed={showToolbar} onClick={() => setShowToolbar((value) => !value)}>
          <span className="text-[15px] font-medium underline underline-offset-4">Aa</span>
        </ComposerIconButton>
        <Popover>
          <PopoverTrigger asChild>
            <ComposerIconButton label="Insert emoji">
              <Smile className="h-4 w-4" />
            </ComposerIconButton>
          </PopoverTrigger>
          <PopoverContent side="top" align="start" className="w-auto p-1.5">
            <div className="grid grid-cols-6 gap-0.5">
              {QUICK_EMOJI.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => insertAtCaret(emoji)}
                  className="flex h-8 w-8 items-center justify-center rounded text-lg hover:bg-muted"
                  aria-label={`Insert ${emoji}`}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
        <ComposerIconButton label="Mention someone" onClick={() => { insertAtCaret('@'); setMentionQuery(''); }}><AtSign className="h-4 w-4" /></ComposerIconButton>
        {allowFiles ? (
          <>
            <span className="mx-1 h-4 w-px bg-border" />
            <ComposerIconButton label="Record video clip" disabled={Boolean(recording)} onClick={() => void startRecording('video')}><Video className="h-4 w-4" /></ComposerIconButton>
            <ComposerIconButton label="Record voice clip" disabled={Boolean(recording)} onClick={() => void startRecording('audio')}><Mic className="h-4 w-4" /></ComposerIconButton>
          </>
        ) : null}
        <span className="mx-1 h-4 w-px bg-border" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild><ComposerIconButton label="Chat shortcuts"><SquareSlash className="h-4 w-4" /></ComposerIconButton></DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top">
            <DropdownMenuItem onSelect={() => insertAtCaret('@assistant ')}>Ask the assistant</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => applyFormat('quote')}>Insert quote</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => applyFormat('codeBlock')}>Insert code block</DropdownMenuItem>
            {allowFiles ? <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => { if (fileInputRef.current) { fileInputRef.current.accept = ''; fileInputRef.current.click(); } }}>Attach a file</DropdownMenuItem></> : null}
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="ml-auto flex items-center gap-1">
          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="h-7 rounded-md px-2.5 text-[12px] font-medium text-muted-foreground hover:bg-muted"
            >
              Cancel
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!canSend}
            aria-label={submitLabel}
            className={cn(
              'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors',
              canSend ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'bg-muted text-muted-foreground',
            )}
          >
            {onCancel ? submitLabel : <SendHorizontal className="h-3.5 w-3.5" />}
          </button>
          {channelId && !onCancel ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><ComposerIconButton label="Send options"><ChevronDown className="h-3.5 w-3.5" /></ComposerIconButton></DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top">
                <DropdownMenuItem disabled={!text.trim() || files.length > 0 || Boolean(recording) || Boolean(replyingTo)} onSelect={openSchedule}>Schedule message…</DropdownMenuItem>
                <DropdownMenuItem onSelect={openSchedule}>View scheduled messages{scheduled.data?.length ? ` (${scheduled.data.length})` : ''}</DropdownMenuItem>
                {files.length > 0 ? <p className="max-w-52 px-2 py-1 text-[11px] text-muted-foreground">Attachments and clips can only be sent now.</p> : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>

      {driveOpen ? (
        <AttachFromDriveDialog
          open
          onOpenChange={setDriveOpen}
          onInsert={({ label, url }) => insertAtCaret(`[${label}](${url}) `)}
        />
      ) : null}

      <Dialog open={linkOpen} onOpenChange={setLinkOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader><DialogTitle>Insert link</DialogTitle><DialogDescription>Add a web address to the selected text.</DialogDescription></DialogHeader>
          <input autoFocus type="url" value={linkUrl} onChange={(event) => setLinkUrl(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') insertLink(); }} aria-label="Link URL" className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring" />
          <DialogFooter><button type="button" onClick={insertLink} className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground">Insert link</button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={scheduleOpen} onOpenChange={setScheduleOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Schedule a message</DialogTitle><DialogDescription>It will send from your account at the selected local time, even if you close this page.</DialogDescription></DialogHeader>
          <label className="space-y-1 text-sm font-medium">Send at
            <input type="datetime-local" value={sendAt} onChange={(event) => setSendAt(event.target.value)} className="block w-full rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring" />
          </label>
          <button type="button" onClick={() => void schedule()} disabled={!text.trim() || files.length > 0 || Boolean(recording) || Boolean(replyingTo) || scheduleMessage.isPending} className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">{scheduleMessage.isPending ? 'Scheduling…' : 'Schedule current message'}</button>
          <div className="border-t border-border pt-3">
            <p className="mb-2 text-[12px] font-medium text-muted-foreground">Scheduled in this conversation</p>
            {scheduled.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : scheduled.data?.length ? (
              <div className="max-h-48 space-y-2 overflow-y-auto">
                {scheduled.data.map((message) => <div key={message.id} className="flex items-start gap-2 rounded-md border border-border p-2 text-sm">
                  <div className="min-w-0 flex-1"><p className="truncate">{tokensToNames(message.body, new Map(people.map((person) => [person.user_id, person])))}</p><p className="text-xs text-muted-foreground">{message.status === 'failed' ? message.last_error ?? 'Could not send' : format(new Date(message.send_at), 'd MMM, h:mm a')}</p></div>
                  <button type="button" onClick={() => cancelScheduled.mutate(message, { onError: (error) => toast.error(error instanceof Error ? error.message : 'Could not cancel') })} disabled={cancelScheduled.isPending} aria-label="Cancel scheduled message" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-4 w-4" /></button>
                </div>)}
              </div>
            ) : <p className="text-sm text-muted-foreground">No scheduled messages.</p>}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
});

const ComposerIconButton = forwardRef<HTMLButtonElement, { label: string; children: ReactNode } & ComponentProps<'button'>>(
  ({ label, children, ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
      {...props}
    >
      {children}
    </button>
  ),
);
ComposerIconButton.displayName = 'ComposerIconButton';

function VideoClipPreview({ file }: { file: File }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);

  return (
    <div className="w-52 overflow-hidden rounded-lg border border-border bg-muted/30">
      <video controls playsInline preload="metadata" src={url} className="aspect-video w-full bg-black object-contain" aria-label={`Preview ${file.name}`} />
      <p className="truncate px-2 py-1 text-[11px] text-muted-foreground">Preview before sending · {file.name}</p>
    </div>
  );
}
