'use client';

import { useState } from 'react';

import type { ToolCall } from '@/lib/chat/types';

/**
 * A tool call, in the shape Astryx gives one: a compact row that says what ran and
 * how long it took, which expands to the detail. Collapsed by default — a running
 * tool is interesting, a finished one is apparatus.
 */
export function ToolCard({ call }: { call: ToolCall }) {
  const [open, setOpen] = useState(false);

  const dot =
    call.status === 'running'
      ? 'bg-secondary animate-breathe'
      : call.status === 'failed'
        ? 'bg-accent'
        : 'bg-primary';

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-line bg-surface/60">
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs transition hover:bg-raised/60"
      >
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
        <span className="font-mono text-[11px] tracking-tight">{call.name}</span>
        <span className="truncate text-muted">{call.summary}</span>
        <span className="ml-auto shrink-0 tabular-nums text-muted/80">
          {call.status === 'running' ? 'running' : call.ms !== undefined ? `${call.ms} ms` : call.status}
        </span>
        <svg
          width="12"
          height="12"
          viewBox="0 0 12 12"
          aria-hidden="true"
          className={`shrink-0 text-muted transition-transform ${open ? 'rotate-90' : ''}`}
        >
          <path d="M4 2.5 8 6l-4 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </button>

      {open && (
        <div className="border-t border-line px-3 py-2 text-[11px] leading-relaxed text-muted">
          <p>
            <span className="text-ink">id</span> <span className="font-mono">{call.id}</span>
          </p>
          <p className="mt-1">
            <span className="text-ink">status</span> {call.status}
            {call.ms !== undefined && ` · ${call.ms} ms`}
          </p>
          <p className="mt-1">
            <span className="text-ink">result</span> {call.summary}
          </p>
        </div>
      )}
    </div>
  );
}
