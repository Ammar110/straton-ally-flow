import { useEffect, useRef, useState } from 'react';
import { expandJam } from './jam-store';

const MARGIN = 8;
const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), [tabindex="0"]';

/** Measured from the bottom: the small window grows upwards when somebody presents. */
export interface JamPosition {
  left: number;
  bottom: number;
}

export function clampPosition(p: JamPosition, size: { width: number; height: number }, view: { width: number; height: number }): JamPosition {
  const clamp = (value: number, max: number) => Math.max(MARGIN, Math.min(value, Math.max(MARGIN, max - MARGIN)));
  return { left: clamp(p.left, view.width - size.width), bottom: clamp(p.bottom, view.height - size.height) };
}

/** Moving the small window, and the keyboard in the large one. */
export function useJamWindow(expanded: boolean) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<JamPosition | null>(null);

  // An open dialog closes on a click outside it. A click in the Jam is not one.
  useEffect(() => {
    const el = backdropRef.current;
    if (!el) return;
    const keep = (event: Event) => event.stopPropagation();
    el.addEventListener('pointerdown', keep);
    return () => el.removeEventListener('pointerdown', keep);
  }, []);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || expanded) return;
    const fit = (wanted: JamPosition) =>
      clampPosition(wanted, { width: frame.offsetWidth, height: frame.offsetHeight }, { width: window.innerWidth, height: window.innerHeight });
    let grip: { x: number; y: number; from: JamPosition } | null = null;
    const move = (event: PointerEvent) => {
      if (grip) setPosition(fit({ left: grip.from.left + event.clientX - grip.x, bottom: grip.from.bottom - (event.clientY - grip.y) }));
    };
    const end = () => {
      grip = null;
      window.removeEventListener('pointermove', move);
    };
    const start = (event: PointerEvent) => {
      const el = event.target as Element;
      if (event.button !== 0 || !el.closest('[data-jam-handle]') || el.closest('button')) return;
      const box = frame.getBoundingClientRect();
      grip = { x: event.clientX, y: event.clientY, from: { left: box.left, bottom: window.innerHeight - box.bottom } };
      window.addEventListener('pointermove', move);
    };
    const refit = () => setPosition((p) => (p ? fit(p) : p));
    frame.addEventListener('pointerdown', start);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('resize', refit);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refit);
    observer?.observe(frame);
    return () => {
      end();
      frame.removeEventListener('pointerdown', start);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('resize', refit);
      observer?.disconnect();
    };
  }, [expanded]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !expanded) return;
    const before = document.activeElement;
    frame.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape' && !document.fullscreenElement) {
        // Not also for what is below, for example a thread.
        event.preventDefault();
        event.stopImmediatePropagation();
        expandJam(false);
      }
      if (event.key !== 'Tab') return;
      const all = [...frame.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const edge = event.shiftKey ? all[0] : all[all.length - 1];
      if (frame.contains(document.activeElement) && document.activeElement !== edge && document.activeElement !== frame) return;
      event.preventDefault();
      (event.shiftKey ? all[all.length - 1] : all[0])?.focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [expanded]);

  return { backdropRef, frameRef, position };
}
