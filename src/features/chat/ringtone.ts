/** Frequency in Hz, start and length in seconds. Flow's own melody, made here: no sound file. */
const MELODY: [number, number, number][] = [
  [587.33, 0, 0.16],
  [739.99, 0.17, 0.16],
  [880, 0.34, 0.16],
  [1174.66, 0.51, 0.34],
  [880, 0.95, 0.16],
  [1174.66, 1.12, 0.42],
];
const REPEAT_MS = 2600;

let context: AudioContext | null = null;

function audio(): AudioContext | null {
  try {
    const Context = window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    context ??= Context ? new Context() : null;
    return context;
  } catch {
    return null;
  }
}

function note(ctx: AudioContext, frequency: number, at: number, length: number, volume: number) {
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  gain.connect(ctx.destination);
  // A soft octave above makes it sound like a bell instead of a beep.
  for (const [type, factor, part] of [['triangle', 1, 1], ['sine', 2, 0.35]] as const) {
    const level = ctx.createGain();
    level.gain.value = part;
    const oscillator = ctx.createOscillator();
    oscillator.type = type;
    oscillator.frequency.value = frequency * factor;
    oscillator.connect(level).connect(gain);
    oscillator.start(at);
    oscillator.stop(at + length + 0.05);
  }
}

function play(notes: [number, number, number][], volume: number) {
  const ctx = audio();
  if (!ctx) return;
  const sound = () => notes.forEach(([f, at, length]) => note(ctx, f, ctx.currentTime + 0.02 + at, length, volume));
  if (ctx.state === 'running') sound();
  // A browser may forbid sound until the page was clicked once. Then nothing is heard, and that is fine.
  else void ctx.resume().then(() => ctx.state === 'running' && sound(), () => {});
}

/** One short sound, for a Jam in a channel. */
export const chime = () => play(MELODY.slice(0, 2), 0.12);

/**
 * Rings until stopped. With several Flow tabs open only one of them rings; if
 * that one is closed, another takes over.
 */
export function startRinging(): () => void {
  let stopped = false;
  let release: () => void = () => {};
  let timer: ReturnType<typeof setInterval> | undefined;
  const ring = () => {
    play(MELODY, 0.2);
    navigator.vibrate?.([300, 150, 300]);
  };
  const begin = () => {
    if (stopped) return;
    ring();
    timer = setInterval(ring, REPEAT_MS);
  };
  const controller = new AbortController();
  if (navigator.locks) {
    void navigator.locks
      .request('flow-jam-ringing', { signal: controller.signal }, () => {
        begin();
        return stopped ? undefined : new Promise<void>((resolve) => (release = resolve));
      })
      .catch(() => {});
  } else begin();
  return () => {
    stopped = true;
    clearInterval(timer);
    controller.abort();
    release();
    navigator.vibrate?.(0);
  };
}
