'use client';

/**
 * MessageWidgets — puts the widgets of a message together, in order.
 *
 * One message can carry several: an IST clock above the answer, a timer to
 * start, the headlines behind a news answer, an agenda of the dates it states,
 * the code it wrote with a live preview, a chart of its numbers. The
 * renderer only has to say which widgets apply; this component decides how
 * they stack and remembers nothing, so it works for streamed, saved and
 * re-rendered messages alike.
 */

import {memo} from 'react';
import {ClockWidget} from './clock-widget';
import {TimerWidget} from './timer-widget';
import {CodeWidget} from './code-widget';
import {ChartWidget} from './chart-widget';
import {ImageWidget} from './image-widget';
import {NewsWidget} from './news-widget';
import {EventsWidget} from './events-widget';
import type {ChatWidget} from '@/lib/chat-widgets';
import type {CodeFile} from '@/lib/chat-widgets';
import {cn} from '@/lib/utils';

/** Live code files for the widget; supplied by the renderer while streaming. */
export interface LiveCodeState {
  file: CodeFile;
  extraFiles: CodeFile[];
  isStreaming: boolean;
  isBuilding: boolean;
}

interface MessageWidgetsProps {
  widgets: ChatWidget[];
  /** Overrides the stored code widget so the preview follows the stream. */
  liveCode?: LiveCodeState | null;
  className?: string;
}

export const MessageWidgets = memo(function MessageWidgets({widgets, liveCode, className}: MessageWidgetsProps) {
  if (widgets.length === 0) return null;

  return (
    <div className={cn('message-widgets mt-3 flex flex-col gap-2', className)}>
      {widgets.map(widget => {
        switch (widget.type) {
          case 'clock':
            return (
              <ClockWidget
                key={`${widget.id}-${widget.type}`}
                source={widget.source}
                offsetMs={widget.offsetMs}
              />
            );
          case 'timer':
            return <TimerWidget key={`${widget.id}-${widget.type}`} seconds={widget.seconds} label={widget.label} />;
          case 'chart':
            return (
              <ChartWidget
                key={`${widget.id}-${widget.type}`}
                title={widget.title}
                kind={widget.kind}
                labels={widget.labels}
                values={widget.values}
                unit={widget.unit}
              />
            );
          case 'news':
            return (
              <NewsWidget
                key={`${widget.id}-${widget.type}`}
                items={widget.items}
                query={widget.query}
                fetchedAt={widget.fetchedAt}
              />
            );
          case 'events':
            return <EventsWidget key={`${widget.id}-${widget.type}`} items={widget.items} />;
          case 'image':
            return (
              <ImageWidget
                key={`${widget.id}-${widget.type}`}
                kind={widget.kind}
                title={widget.title}
                src={widget.src}
                svg={widget.svg}
              />
            );
          case 'code': {
            const file: CodeFile = liveCode?.file ?? {
              filename: widget.filename,
              language: widget.language,
              code: widget.code,
              start: 0,
              end: 0,
              open: false,
            };
            const extraFiles: CodeFile[] = liveCode?.extraFiles ?? (widget.extraFiles ?? []).map((extra, index) => ({
              ...extra,
              start: index,
              end: index,
              open: false,
            }));
            return (
              <CodeWidget
                key={`${widget.id}-${widget.type}`}
                file={file}
                extraFiles={extraFiles}
                isStreaming={liveCode?.isStreaming ?? false}
                isBuilding={liveCode?.isBuilding ?? false}
              />
            );
          }
          default:
            return null;
        }
      })}
    </div>
  );
});
