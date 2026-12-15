'use client';

/**
 * TimerWidget — a countdown the user can actually use, not just read.
 *
 * When a chat asks for "a 5 minute timer" or "countdown from 30 seconds" the
 * reply carries this widget: start, pause and reset, with a ring that drains
 * and a soft beep when it reaches zero. It is pure client state, so it keeps
 * counting while the rest of the chat scrolls.
 */

import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Pause, Play, RotateCcw, Timer as TimerIcon, Volume2, VolumeX} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';

interface TimerWidgetProps {
  seconds: number;
  label?: string;
  className?: string;
}

function formatClock(totalSeconds: number): {main: string; tenths: string} {
  const safe = Math.max(0, totalSeconds);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  const pad = (value: number) => String(value).padStart(2, '0');
  return {
    main: hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`,
    tenths: String(tenths),
  };
}

/** Three short rising beeps, played with the Web Audio API (no asset needed). */
function playChime() {
  try {
    const AudioContextClass = window.AudioContext ?? (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!AudioContextClass) return;
    const context = new AudioContextClass();
    [0, 0.22, 0.44].forEach((delay, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = 660 + index * 220;
      gain.gain.setValueAtTime(0.0001, context.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(0.16, context.currentTime + delay + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + delay + 0.2);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(context.currentTime + delay);
      oscillator.stop(context.currentTime + delay + 0.22);
    });
    window.setTimeout(() => void context.close(), 1200);
  } catch {
    // Audio is a nicety; a blocked context must never break the timer.
  }
}

export function TimerWidget({seconds, label, className}: TimerWidgetProps) {
  const total = Math.max(1, Math.round(seconds));
  const [remaining, setRemaining] = useState(total);
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const [muted, setMuted] = useState(false);
  const endAtRef = useRef<number | null>(null);

  // Tick against a wall-clock deadline, so a throttled tab is still correct.
  useEffect(() => {
    if (!running) return;
    const tick = () => {
      const endAt = endAtRef.current;
      if (endAt === null) return;
      const left = (endAt - Date.now()) / 1000;
      if (left <= 0) {
        setRemaining(0);
        setRunning(false);
        setFinished(true);
        endAtRef.current = null;
        if (!muted) playChime();
        return;
      }
      setRemaining(left);
    };
    tick();
    const interval = window.setInterval(tick, 100);
    return () => window.clearInterval(interval);
  }, [running, muted]);

  const start = useCallback(() => {
    endAtRef.current = Date.now() + remaining * 1000;
    setFinished(false);
    setRunning(true);
  }, [remaining]);

  const pause = useCallback(() => {
    setRunning(false);
    endAtRef.current = null;
  }, []);

  const reset = useCallback(() => {
    setRunning(false);
    setFinished(false);
    endAtRef.current = null;
    setRemaining(total);
  }, [total]);

  const progress = remaining / total;
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const display = formatClock(remaining);
  const title = useMemo(() => label ?? `${Math.round(total / 60)} minute timer`, [label, total]);

  return (
    <div
      className={cn(
        'timer-widget flex flex-col gap-4 rounded-2xl border border-border/70 bg-card/70 p-4 shadow-sm sm:flex-row sm:items-center sm:gap-5',
        finished && 'timer-widget-done border-primary/50',
        className
      )}
      role="group"
      aria-label={`${title}, ${Math.ceil(remaining)} seconds remaining`}
    >
      <div className="relative mx-auto h-28 w-28 shrink-0 sm:mx-0">
        <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" aria-hidden="true">
          <circle cx="50" cy="50" r={radius} fill="none" strokeWidth="7" className="stroke-muted" />
          <circle
            cx="50"
            cy="50"
            r={radius}
            fill="none"
            strokeWidth="7"
            strokeLinecap="round"
            className={cn('transition-[stroke-dashoffset] duration-150 ease-linear', finished ? 'stroke-emerald-500' : 'stroke-primary')}
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - progress)}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-mono text-xl font-bold tabular-nums leading-none text-foreground">
            {display.main}
            <span className="text-xs text-muted-foreground">.{display.tenths}</span>
          </span>
          <span className="mt-0.5 text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            {finished ? 'Done' : running ? 'Running' : remaining === total ? 'Ready' : 'Paused'}
          </span>
        </div>
      </div>

      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex items-center gap-2">
          <TimerIcon className={cn('h-4 w-4', finished ? 'text-emerald-500' : 'text-primary')} aria-hidden="true" />
          <p className="truncate text-sm font-semibold text-foreground">{title}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            className="h-9 gap-1.5"
            onClick={running ? pause : start}
            disabled={finished}
          >
            {running ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {running ? 'Pause' : remaining === total ? 'Start' : 'Resume'}
          </Button>
          <Button type="button" size="sm" variant="outline" className="h-9 gap-1.5" onClick={reset}>
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="h-9 w-9"
            onClick={() => setMuted(value => !value)}
            aria-pressed={muted}
            title={muted ? 'Sound off' : 'Sound on'}
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            <span className="sr-only">{muted ? 'Turn sound on' : 'Turn sound off'}</span>
          </Button>
        </div>

        {finished && (
          <p className="animate-in fade-in text-xs font-medium text-emerald-600 dark:text-emerald-400">
            Time&apos;s up — press Reset to use it again.
          </p>
        )}
      </div>
    </div>
  );
}
