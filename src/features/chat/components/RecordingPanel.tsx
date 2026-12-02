import { useEffect, useRef, useState } from 'react';
import { Check, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';

/** How loud the microphone is, 0 to 1, many times a second. */
function useLevel(stream: MediaStream | null, onLevel: (level: number) => void) {
  const latest = useRef(onLevel);
  latest.current = onLevel;
  useEffect(() => {
    if (!stream || !stream.getAudioTracks?.().length) return;
    const Context = window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return;
    let context: AudioContext;
    try {
      context = new Context();
    } catch {
      return;
    }
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.6;
    const source = context.createMediaStreamSource(stream);
    source.connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    let frame = 0;
    const tick = () => {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
      // Speech sits around 0.02 to 0.2 RMS: stretch it so a normal voice fills the space.
      latest.current(Math.min(1, Math.sqrt(sum / samples.length) * 4.5));
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => {
      cancelAnimationFrame(frame);
      source.disconnect();
      void context.close().catch(() => {});
    };
  }, [stream]);
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

function Actions({ onStop, onDiscard, kind }: { onStop: () => void; onDiscard: () => void; kind: 'voice' | 'video' }) {
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <button type="button" onClick={onDiscard} aria-label={`Discard ${kind} clip`} title="Discard" className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive">
        <Trash2 className="h-4 w-4" />
      </button>
      <button type="button" onClick={onStop} aria-label={`Stop and attach ${kind} clip`} title="Stop and attach" className="flex h-8 items-center gap-1.5 rounded-full bg-primary pl-2.5 pr-3 text-[12px] font-semibold text-primary-foreground shadow-sm transition hover:bg-primary/90">
        <Check className="h-4 w-4" /> Attach
      </button>
    </div>
  );
}

/**
 * A voice clip being recorded: the sound drawn as it comes in, a ribbon of
 * capsules that flows from right to left, brightest where it is being written.
 */
export function VoiceRecordingPanel({ stream, seconds, onStop, onDiscard }: { stream: MediaStream | null; seconds: number; onStop: () => void; onDiscard: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const orbRef = useRef<HTMLSpanElement>(null);
  const history = useRef<number[]>([]);
  const last = useRef(0);

  useLevel(stream, (level) => {
    if (orbRef.current) orbRef.current.style.transform = `scale(${1 + level * 0.55})`;
    const now = performance.now();
    if (now - last.current < 55) return;
    last.current = now;
    history.current.push(level);
    if (history.current.length > 240) history.current.shift();
    draw();
  });

  const draw = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
    if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const style = getComputedStyle(canvas);
    const primary = `hsl(${style.getPropertyValue('--primary').trim() || '243 75% 59%'})`;
    const gradient = ctx.createLinearGradient(0, 0, width, 0);
    gradient.addColorStop(0, 'rgba(217, 70, 239, 0.15)');
    gradient.addColorStop(0.55, primary);
    gradient.addColorStop(1, '#22d3ee');
    ctx.fillStyle = gradient;
    const step = 5;
    const bars = Math.floor(width / step);
    const values = history.current.slice(-bars);
    const middle = height / 2;
    values.forEach((value, index) => {
      const x = width - (values.length - index) * step;
      // A gentle swell keeps silence from looking like a flat line.
      const idle = 0.08 + 0.04 * Math.sin((index + values.length) / 3);
      const h = Math.max(3, (Math.max(value, idle) * (height - 4)));
      ctx.globalAlpha = 0.35 + 0.65 * (index / Math.max(1, values.length - 1));
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, middle - h / 2, 3, h, 1.5);
      else ctx.rect(x, middle - h / 2, 3, h);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
  };

  return (
    <div role="status" aria-label={`Recording a voice clip, ${clock(seconds)}`} className="mx-2 mb-2 flex items-center gap-3 rounded-xl border border-primary/20 bg-gradient-to-r from-primary/[0.07] via-fuchsia-500/[0.05] to-cyan-400/[0.07] px-2.5 py-2 animate-in fade-in-0 slide-in-from-bottom-1">
      <span className="relative flex h-9 w-9 shrink-0 items-center justify-center">
        <span ref={orbRef} className="absolute inset-0 rounded-full bg-gradient-to-br from-fuchsia-500 via-primary to-cyan-400 opacity-80 blur-[2px] transition-transform duration-75" aria-hidden />
        <span className="absolute inset-[3px] rounded-full bg-background" aria-hidden />
        <span className="flow-rec-dot relative h-2.5 w-2.5 rounded-full bg-rose-500" aria-hidden />
      </span>
      <canvas ref={canvasRef} className="h-9 min-w-0 flex-1" aria-hidden />
      <span className="w-11 shrink-0 text-right text-[12px] font-semibold tabular-nums text-foreground/80">{clock(seconds)}</span>
      <Actions kind="voice" onStop={onStop} onDiscard={onDiscard} />
    </div>
  );
}

/**
 * A video clip being recorded: a round mirror of the camera inside a ring that
 * fills once a minute and glows with the voice.
 */
export function VideoRecordingPanel({ stream, seconds, onStop, onDiscard }: { stream: MediaStream; seconds: number; onStop: () => void; onDiscard: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const glowRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    return () => {
      video.srcObject = null;
    };
  }, [stream]);

  useLevel(stream, (level) => {
    if (glowRef.current) glowRef.current.style.boxShadow = `0 0 ${10 + level * 34}px ${2 + level * 8}px hsl(var(--primary) / ${0.25 + level * 0.5})`;
  });

  const size = 132;
  const radius = size / 2 - 4;
  const circumference = 2 * Math.PI * radius;
  const fraction = (seconds % 60) / 60;

  return (
    <div role="status" aria-label={`Recording a video clip, ${clock(seconds)}`} className="mx-2 mb-2 flex items-center gap-4 overflow-hidden rounded-xl border border-border bg-gradient-to-br from-zinc-900 via-zinc-900 to-primary/40 p-3 text-white animate-in fade-in-0 zoom-in-95">
      <div ref={glowRef} className="relative shrink-0 rounded-full transition-shadow duration-100" style={{ width: size, height: size }}>
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          onPlaying={() => setReady(true)}
          aria-label="Live camera preview"
          className={cn('absolute inset-[8px] h-[calc(100%-16px)] w-[calc(100%-16px)] -scale-x-100 rounded-full bg-black object-cover transition-opacity duration-300', ready ? 'opacity-100' : 'opacity-0')}
        />
        <svg className="absolute inset-0 -rotate-90" width={size} height={size} aria-hidden>
          <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="rgb(255 255 255 / 0.12)" strokeWidth="4" />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="url(#flow-video-ring)"
            strokeWidth="4"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - (fraction || (seconds > 0 ? 1 : 0)))}
            className="transition-[stroke-dashoffset] duration-1000 ease-linear"
          />
          <defs>
            <linearGradient id="flow-video-ring" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#f43f5e" />
              <stop offset="50%" stopColor="#d946ef" />
              <stop offset="100%" stopColor="#22d3ee" />
            </linearGradient>
          </defs>
        </svg>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/90 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.18em]">
            <span className="flow-rec-dot h-1.5 w-1.5 rounded-full bg-white" aria-hidden /> Rec
          </span>
          <span className="text-[22px] font-semibold tabular-nums leading-none">{clock(seconds)}</span>
        </div>
        <p className="text-[12px] text-white/60">Look into the camera. The clip is attached when you stop.</p>
        <div className="flex items-center gap-1.5 [&_button:first-child]:text-white/70 [&_button:first-child:hover]:bg-white/10 [&_button:first-child:hover]:text-white">
          <Actions kind="video" onStop={onStop} onDiscard={onDiscard} />
        </div>
      </div>
    </div>
  );
}
