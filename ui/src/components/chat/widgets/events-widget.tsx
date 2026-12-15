'use client';

/**
 * EventsWidget — the dates in a reply, as an agenda.
 *
 * "What's happening this week", an exam timetable, a fixture list: the answer is
 * a sequence of dated things, and a paragraph makes the reader hunt for each
 * date. The rows come from `eventsFromReply` (`lib/chat-events.ts`), which only
 * reads dates the reply actually states in a list or table — so a row here is
 * always something the answer promised on that day, never something inferred.
 *
 * The chip shows the date itself (day + month) because "in 3 days" is only true
 * until midnight; the relative label sits beside it as a convenience.
 */

// Explicit React for the same reason as news-widget.tsx (classic JSX in tests).
import React from 'react';
import {CalendarDays} from 'lucide-react';
import {cn} from '@/lib/utils';
import {eventChip, eventDayLabel, type ReplyEvent} from '@/lib/chat-events';

interface EventsWidgetProps {
  items: ReplyEvent[];
  className?: string;
}

/** "Today" and "Tomorrow" are worth colouring; anything else is neutral. */
function isNear(dateISO: string, now = Date.now()): boolean {
  const label = eventDayLabel(dateISO, now);
  return label === 'Today' || label === 'Tomorrow';
}

export function EventsWidget({items, className}: EventsWidgetProps) {
  if (!items?.length) return null;

  return (
    <section
      className={cn(
        'events-widget not-prose my-3 overflow-hidden rounded-2xl border border-border/70 bg-card/70 shadow-sm',
        className,
      )}
      aria-label="Events by date"
    >
      <header className="flex items-center gap-2 border-b border-border/60 px-4 py-2.5">
        <CalendarDays className="h-4 w-4 text-primary" aria-hidden="true" />
        <p className="text-xs font-semibold text-foreground">Events</p>
        <span className="text-[11px] text-muted-foreground">
          {items.length} {items.length === 1 ? 'date' : 'dates'}
        </span>
      </header>

      <ol className="divide-y divide-border/50">
        {items.map(item => {
          const chip = eventChip(item.dateISO);
          const near = isNear(item.dateISO);
          return (
            <li key={`${item.dateISO}-${item.title}`} className="flex items-start gap-3 px-4 py-2.5">
              <span
                className={cn(
                  'flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-xl border text-center leading-none',
                  near
                    ? 'border-primary/30 bg-primary/10 text-primary'
                    : 'border-border/70 bg-muted/50 text-foreground',
                )}
                aria-hidden="true"
              >
                <span className="text-sm font-semibold">{chip.day}</span>
                <span className="mt-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">{chip.month}</span>
              </span>

              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium leading-snug text-foreground">{item.title}</span>
                <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-muted-foreground">
                  <span className={near ? 'font-medium text-primary' : undefined}>
                    {eventDayLabel(item.dateISO)}
                  </span>
                  {item.timeLabel ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{item.timeLabel}</span>
                    </>
                  ) : null}
                  {item.detail ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{item.detail}</span>
                    </>
                  ) : null}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
