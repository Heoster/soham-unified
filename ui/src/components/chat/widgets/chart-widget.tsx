'use client';

/**
 * ChartWidget — when a reply compares numbers in a table, the chat draws them.
 *
 * Reads the labels and values the reply already contains (see
 * chartFromReply in chat-widgets.ts) and renders a compact bar or line chart
 * in theme colours. Hovering a bar shows its exact value; the original table
 * stays in the message underneath.
 */

import {useMemo} from 'react';
import {BarChart3, TrendingUp} from 'lucide-react';
import {cn} from '@/lib/utils';

interface ChartWidgetProps {
  title: string;
  kind: 'bar' | 'line';
  labels: string[];
  values: number[];
  unit?: string;
  className?: string;
}

const PALETTE = [
  'hsl(var(--chart-1))',
  'hsl(var(--chart-2))',
  'hsl(var(--chart-3))',
  'hsl(var(--chart-4))',
  'hsl(var(--chart-5))',
];

function formatValue(value: number, unit?: string): string {
  const rounded = Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 100) / 100;
  return `${rounded.toLocaleString('en-IN')}${unit ?? ''}`;
}

export function ChartWidget({title, kind, labels, values, unit, className}: ChartWidgetProps) {
  const max = Math.max(...values, 0);
  const min = Math.min(...values, 0);
  const span = max - min || 1;

  // Line geometry in a 100×40 viewBox.
  const points = useMemo(() => {
    if (kind !== 'line') return [] as {x: number; y: number}[];
    return values.map((value, index) => ({
      x: values.length === 1 ? 50 : (index / (values.length - 1)) * 100,
      y: 36 - ((value - min) / span) * 32,
    }));
  }, [kind, values, min, span]);

  return (
    <figure
      className={cn(
        'chart-widget not-prose my-3 rounded-2xl border border-border/70 bg-card/70 p-4 shadow-sm',
        className
      )}
    >
      <figcaption className="mb-3 flex items-center gap-2">
        {kind === 'line' ? (
          <TrendingUp className="h-4 w-4 text-primary" aria-hidden="true" />
        ) : (
          <BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" />
        )}
        <p className="text-xs font-semibold text-foreground">{title}</p>
      </figcaption>

      {kind === 'bar' ? (
        <div className="space-y-2">
          {labels.map((label, index) => (
            <div key={`${label}-${index}`} className="flex items-center gap-2">
              <span className="w-24 shrink-0 truncate text-[11px] text-muted-foreground" title={label}>
                {label}
              </span>
              <div className="relative h-4 flex-1 overflow-hidden rounded-full bg-muted">
                <div
                  className="chart-widget-bar h-full rounded-full transition-[width] duration-700 ease-out"
                  style={{
                    width: `${Math.max(2, (values[index] / (max || 1)) * 100)}%`,
                    background: PALETTE[index % PALETTE.length],
                  }}
                />
              </div>
              <span className="w-16 shrink-0 text-right text-[11px] font-medium tabular-nums text-foreground">
                {formatValue(values[index], unit)}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-2">
          <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-32 w-full" role="img" aria-label={title}>
            <line x1="0" y1="36" x2="100" y2="36" className="stroke-border" strokeWidth="0.4" />
            <polyline
              points={points.map(point => `${point.x},${point.y}`).join(' ')}
              fill="none"
              stroke="hsl(var(--primary))"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              className="chart-widget-line"
            />
            {points.map((point, index) => (
              <circle key={index} cx={point.x} cy={point.y} r="1.6" fill="hsl(var(--primary))" vectorEffect="non-scaling-stroke">
                <title>{`${labels[index]}: ${formatValue(values[index], unit)}`}</title>
              </circle>
            ))}
          </svg>
          <div className="flex overflow-hidden">
            {labels.map((label, index) => (
              <span key={`${label}-${index}`} className="min-w-0 flex-1 truncate text-center text-[10px] text-muted-foreground" title={label}>
                {label}
              </span>
            ))}
          </div>
        </div>
      )}
    </figure>
  );
}
