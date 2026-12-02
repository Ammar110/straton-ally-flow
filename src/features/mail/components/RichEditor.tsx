import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, Highlighter, IndentDecrease, IndentIncrease, Italic, Link2, List, ListOrdered,
  Minus, Palette, Quote, Redo2, RemoveFormatting, Strikethrough, Underline, Undo2, Unlink,
} from 'lucide-react';
import { cn } from '@/lib/utils';

// The message body: a contentEditable area with the formatting toolbar people
// expect in a mail app. The HTML it writes is what the server sends.

export interface RichEditorHandle {
  focus(): void;
  getHtml(): string;
  getText(): string;
  isEmpty(): boolean;
  insertHtml(html: string): void;
  setHtml(html: string): void;
}

const FONTS = ['Arial', 'Calibri', 'Aptos', 'Georgia', 'Times New Roman', 'Verdana'];
const SIZES: { label: string; value: string }[] = [
  { label: 'Small', value: '2' },
  { label: 'Normal', value: '3' },
  { label: 'Large', value: '4' },
  { label: 'Larger', value: '5' },
  { label: 'Huge', value: '6' },
];
const BLOCKS: { label: string; value: string }[] = [
  { label: 'Normal text', value: 'p' },
  { label: 'Heading 1', value: 'h1' },
  { label: 'Heading 2', value: 'h2' },
  { label: 'Heading 3', value: 'h3' },
];

function ToolButton({ label, onClick, active, children }: { label: string; onClick: () => void; active?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        'flex h-7 w-7 shrink-0 items-center justify-center rounded transition-colors hover:bg-muted',
        active ? 'bg-muted text-foreground' : 'text-muted-foreground',
      )}
    >
      {children}
    </button>
  );
}

export const RichEditor = forwardRef<RichEditorHandle, {
  initialHtml: string;
  onChange: (html: string) => void;
  ariaLabel?: string;
  className?: string;
  autoFocus?: boolean;
}>(function RichEditor({ initialHtml, onChange, ariaLabel = 'Message', className, autoFocus = false }, ref) {
  const editor = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<Record<string, boolean>>({});
  const [linkOpen, setLinkOpen] = useState(false);
  const [link, setLink] = useState('');

  const read = useCallback(() => editor.current?.innerHTML ?? '', []);

  const emit = useCallback(() => onChange(read()), [onChange, read]);

  const sync = useCallback(() => {
    const state = (command: string) => {
      try {
        return document.queryCommandState(command);
      } catch {
        return false;
      }
    };
    setActive({
      bold: state('bold'), italic: state('italic'), underline: state('underline'), strikeThrough: state('strikeThrough'),
      justifyLeft: state('justifyLeft'), justifyCenter: state('justifyCenter'), justifyRight: state('justifyRight'),
      justifyFull: state('justifyFull'), insertUnorderedList: state('insertUnorderedList'), insertOrderedList: state('insertOrderedList'),
    });
  }, []);

  const run = useCallback((command: string, value?: string) => {
    editor.current?.focus();
    document.execCommand('styleWithCSS', false, 'true');
    document.execCommand(command, false, value);
    sync();
    emit();
  }, [emit, sync]);

  useImperativeHandle(ref, () => ({
    focus() { editor.current?.focus(); },
    getHtml: read,
    getText() { return editor.current?.innerText ?? ''; },
    isEmpty() { return !(editor.current?.innerText ?? '').trim(); },
    insertHtml(html) {
      editor.current?.focus();
      document.execCommand('insertHTML', false, html);
      emit();
    },
    setHtml(html) {
      if (!editor.current) return;
      editor.current.innerHTML = html;
      emit();
    },
  }), [emit, read]);

  useEffect(() => {
    if (!editor.current) return;
    editor.current.innerHTML = initialHtml;
    document.execCommand('defaultParagraphSeparator', false, 'p');
    if (autoFocus) {
      editor.current.focus();
      const range = document.createRange();
      range.selectNodeContents(editor.current);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    // The initial body is read once; typing keeps its own state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyLink = () => {
    const url = link.trim();
    if (url) {
      const withProtocol = /^(https?:|mailto:|tel:)/i.test(url) ? url : `https://${url}`;
      run('createLink', withProtocol);
    } else {
      run('unlink');
    }
    setLink('');
    setLinkOpen(false);
  };

  const select = 'h-7 max-w-[112px] shrink-0 rounded border border-border bg-background px-1 text-[12px] outline-none';

  return (
    <div className={cn('flex min-h-0 flex-1 flex-col', className)}>
      <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-border px-2 py-1" role="toolbar" aria-label="Formatting">
        <ToolButton label="Undo" onClick={() => run('undo')}><Undo2 className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Redo" onClick={() => run('redo')}><Redo2 className="h-3.5 w-3.5" /></ToolButton>
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        <select aria-label="Text style" className={select} value="" onChange={(event) => { if (event.target.value) run('formatBlock', event.target.value); event.target.value = ''; }}>
          <option value="">Style</option>
          {BLOCKS.map((block) => <option key={block.value} value={block.value}>{block.label}</option>)}
        </select>
        <select aria-label="Font" className={select} value="" onChange={(event) => { if (event.target.value) run('fontName', event.target.value); event.target.value = ''; }}>
          <option value="">Font</option>
          {FONTS.map((font) => <option key={font} value={font}>{font}</option>)}
        </select>
        <select aria-label="Size" className={select} value="" onChange={(event) => { if (event.target.value) run('fontSize', event.target.value); event.target.value = ''; }}>
          <option value="">Size</option>
          {SIZES.map((size) => <option key={size.value} value={size.value}>{size.label}</option>)}
        </select>
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        <ToolButton label="Bold" active={active.bold} onClick={() => run('bold')}><Bold className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Italic" active={active.italic} onClick={() => run('italic')}><Italic className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Underline" active={active.underline} onClick={() => run('underline')}><Underline className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Strikethrough" active={active.strikeThrough} onClick={() => run('strikeThrough')}><Strikethrough className="h-3.5 w-3.5" /></ToolButton>
        <label title="Text colour" className="flex h-7 w-8 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted">
          <Palette className="h-3.5 w-3.5" />
          <input type="color" aria-label="Text colour" defaultValue="#18181b" className="sr-only" onChange={(event) => run('foreColor', event.target.value)} />
        </label>
        <label title="Highlight" className="flex h-7 w-8 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted">
          <Highlighter className="h-3.5 w-3.5" />
          <input type="color" aria-label="Highlight colour" defaultValue="#fef08a" className="sr-only" onChange={(event) => run('hiliteColor', event.target.value)} />
        </label>
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        <ToolButton label="Align left" active={active.justifyLeft} onClick={() => run('justifyLeft')}><AlignLeft className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Align centre" active={active.justifyCenter} onClick={() => run('justifyCenter')}><AlignCenter className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Align right" active={active.justifyRight} onClick={() => run('justifyRight')}><AlignRight className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Justify" active={active.justifyFull} onClick={() => run('justifyFull')}><AlignJustify className="h-3.5 w-3.5" /></ToolButton>
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        <ToolButton label="Bulleted list" active={active.insertUnorderedList} onClick={() => run('insertUnorderedList')}><List className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Numbered list" active={active.insertOrderedList} onClick={() => run('insertOrderedList')}><ListOrdered className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Increase indent" onClick={() => run('indent')}><IndentIncrease className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Decrease indent" onClick={() => run('outdent')}><IndentDecrease className="h-3.5 w-3.5" /></ToolButton>
        <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />
        <ToolButton label="Quote" onClick={() => run('formatBlock', 'blockquote')}><Quote className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Horizontal line" onClick={() => run('insertHorizontalRule')}><Minus className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Link" active={linkOpen} onClick={() => setLinkOpen((open) => !open)}><Link2 className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Remove link" onClick={() => run('unlink')}><Unlink className="h-3.5 w-3.5" /></ToolButton>
        <ToolButton label="Clear formatting" onClick={() => run('removeFormat')}><RemoveFormatting className="h-3.5 w-3.5" /></ToolButton>
      </div>

      {linkOpen ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5">
          <input
            value={link}
            onChange={(event) => setLink(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); applyLink(); } }}
            placeholder="https://example.com"
            aria-label="Link address"
            className="h-7 min-w-0 flex-1 rounded border border-border bg-background px-2 text-[12px] outline-none"
            autoFocus
          />
          <button type="button" onClick={applyLink} className="h-7 rounded px-2 text-[12px] font-medium text-foreground hover:bg-muted">Apply</button>
          <button type="button" onClick={() => { setLinkOpen(false); setLink(''); }} className="h-7 rounded px-2 text-[12px] text-muted-foreground hover:bg-muted">Cancel</button>
        </div>
      ) : null}

      <div
        ref={editor}
        contentEditable
        role="textbox"
        aria-multiline="true"
        aria-label={ariaLabel}
        suppressContentEditableWarning
        onInput={emit}
        onKeyUp={sync}
        onMouseUp={sync}
        onFocus={sync}
        className={cn(
          'min-h-[180px] flex-1 overflow-y-auto px-4 py-3 text-[14px] leading-relaxed outline-none',
          '[&_a]:text-primary [&_a]:underline [&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground',
          '[&_h1]:my-1 [&_h1]:text-[20px] [&_h1]:font-semibold [&_h2]:my-1 [&_h2]:text-[17px] [&_h2]:font-semibold [&_h3]:my-1 [&_h3]:text-[15px] [&_h3]:font-semibold',
          '[&_hr]:my-3 [&_hr]:border-border [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5',
        )}
      />
    </div>
  );
});
