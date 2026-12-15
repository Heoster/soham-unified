'use client';

/**
 * ClockWidget — SOHAM's IST digital clock, shown in a chat when the user asks
 * for the time or the date.
 *
 * The big digits tick every second from SOHAM's server clock (see
 * use-soham-clock.ts). The date under it, the AM/PM dot and the sync badge
 * make clear it is IST and, when the server could be reached, that it has
 * been synced with it — not a guess from the visitor's own device.
 */

import {useSohamClock} from '@/hooks/use-soham-clock';
import {cn} from '@/lib/utils';
import {AlarmClock, Globe2, RefreshCw, WifiOff} from 'lucide-react';

interface ClockWidgetProps {
  /** 'server' when the message already carries a synced offset. */
  source?: 'server' | 'device';
  offsetMs?: number;
  className?: string;
}

export function ClockWidget({source = 'device', offsetMs = 0, className}: ClockWidgetProps) {
  const clock = useSohamClock();
  // A message saved with a server offset starts out synced; the live hook then
  // keeps it exact.
  const synced = clock.isSynced || (source === 'server' && clock.source === 'device' && offsetMs !== 0);
  const {time} = clock;
  const [hours, minutes, seconds] = [time.time12.split(':')[0], time.time12.split(':')[1], time.timeWithSeconds.split(':')[2]];

  return (
    <div
      className={cn(
        'clock-widget relative isolate overflow-hidden rounded-2xl border border-primary/25 bg-gradient-to-br from-primary/[0.10] via-background to-background p-4 shadow-sm sm:p-5',
        className
      )}
      role="group"
      aria-label={`SOHAM clock, ${time.timeWithSeconds} India Standard Time, ${time.dateLong}`}
    >
      {/* Soft moving glow behind the digits */}
      <div
        aria-hidden="true"
        className="clock-widget-glow pointer-events-none absolute -right-10 -top-16 h-40 w-40 rounded-full bg-primary/20 blur-3xl"
      />

      <div className="relative flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
          <AlarmClock className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          SOHAM clock
          <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] tracking-[0.12em] text-primary">
            {time.timezoneLabel}
          </span>
        </div>

        <div
          className={cn(
            'flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium',
            synced
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400'
          )}
          title={
            synced
              ? `Synced with SOHAM's server clock (${time.utcOffset})`
              : 'Server clock not reachable — showing IST from this device'
          }
        >
          {synced ? (
            <>
              <Globe2 className="h-2.5 w-2.5" aria-hidden="true" />
              Server synced
            </>
          ) : (
            <>
              <WifiOff className="h-2.5 w-2.5" aria-hidden="true" />
              Device clock
            </>
          )}
          {clock.syncing && <RefreshCw className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />}
        </div>
      </div>

      <div className="relative mt-3 flex items-end gap-1.5 font-mono tabular-nums">
        <span className="clock-widget-digits text-[clamp(2.6rem,11vw,4rem)] font-bold leading-none tracking-tight text-foreground">
          {hours}
          <span className="clock-widget-colon text-primary">:</span>
          {minutes}
          <span className="ml-1 hidden align-top text-[1.4rem] font-semibold leading-none text-muted-foreground sm:inline-block">
            :{seconds}
          </span>
        </span>
        <span className="mb-1 flex flex-col gap-0.5 text-[11px] font-semibold leading-none">
          <span className="text-muted-foreground">{time.meridiem}</span>
          <span className="text-primary">{time.timezoneLabel}</span>
        </span>
      </div>

      <p className="relative mt-2 text-sm text-foreground/90">
        <span className="font-semibold">{time.weekday}</span>
        <span className="text-muted-foreground">, {time.dateLong.replace(`${time.weekday}, `, '')}</span>
      </p>
      <p className="relative mt-1 font-mono text-[11px] tabular-nums text-muted-foreground sm:hidden">
        {time.timeWithSeconds} · {time.utcOffset}
      </p>
      <p className="relative mt-1 hidden text-[11px] text-muted-foreground sm:block">
        {time.utcOffset} · India Standard Time · SOHAM's server clock
      </p>
    </div>
  );
}
