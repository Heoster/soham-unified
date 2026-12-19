'use client';

/**
 * The live trace.
 *
 * ── Why this is a list of typed entries, not a chat log ────────────────────
 *
 * A harness run is not a conversation. It is a sequence of decisions and effects:
 * a plan, a task starting, a tool being called, a result, an artifact, a warning,
 * a final answer. Rendering that as chat bubbles loses exactly the information a
 * person needs when something goes wrong — which step, with what arguments, how
 * long it took, and what came back.
 *
 * So each entry is a card with a type, a timestamp, a duration and its payload.
 * Tool payloads are collapsed by default: the interesting part of "it searched
 * the web" is the query and the answer, not four thousand characters of raw
 * result that nobody reads until something is wrong.
 *
 * ── Live means live ───────────────────────────────────────────────────────
 *
 * Streaming deltas are appended to the *current* card while it is being written,
 * so the person watches the model think rather than watching a spinner. The
 * cursor is the smallest possible signal that proves the run is not hung.
 */

import { memo, useEffect, useRef } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Brain,
  CheckCircle2,
  CircleDashed,
  FileCode2,
  GitBranch,
  ListChecks,
  Loader2,
  Sparkles,
  Terminal,
  XCircle,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import type { AgentEvent, AgentRole, Artifact, Plan, ToolName } from '@/lib/agent/types';
import { parseMediaArtifact } from '@/lib/agent/media';
import { PlaylistPlayer, VideoEmbed } from './media-embed';

export type TimelineEntry =
  | { kind: 'agent'; at: number; agentId: string; name: string; tagline?: string; matched: string[]; reason: 'auto' | 'pinned' | 'fallback' }
  | { kind: 'plan'; at: number; plan: Plan }
  | { kind: 'task'; at: number; taskId: string; title: string; role: AgentRole; brief: string; status: 'running' | 'done' | 'failed'; summary?: string }
  | { kind: 'think'; at: number; taskId?: string; text: string }
  | { kind: 'tool'; at: number; taskId?: string; tool: ToolName; input: unknown; content?: string; ok?: boolean; elapsedMs?: number; spilledTo?: string }
  | { kind: 'artifact'; at: number; artifact: Artifact }
  | { kind: 'memory'; at: number; key: string; value: string }
  | { kind: 'warning'; at: number; message: string }
  | { kind: 'error'; at: number; message: string }
  | { kind: 'compaction'; at: number; before: number; after: number; summary: string }
  | { kind: 'final'; at: number; text: string }
  | { kind: 'done'; at: number; reason: string; steps: number; tokens: number; costUsd: number };

/** Fold a raw event into the timeline, keeping the list readable. */
export function reduceTimeline(entries: TimelineEntry[], event: AgentEvent): TimelineEntry[] {
  switch (event.type) {
    case 'agent':
      return [
        ...entries,
        {
          kind: 'agent',
          at: event.at,
          agentId: event.agentId,
          name: event.name,
          tagline: event.tagline,
          matched: event.matched,
          reason: event.reason,
        },
      ];

    case 'plan':
      return [...entries, { kind: 'plan', at: event.at, plan: event.plan }];

    case 'task.start':
      return [
        ...entries,
        {
          kind: 'task',
          at: event.at,
          taskId: event.taskId,
          title: event.title,
          role: event.role,
          brief: event.brief,
          status: 'running',
        },
      ];

    case 'task.end': {
      // Update the matching running task in place, so the card keeps its
      // position and the reader's eye does not have to re-find it.
      const index = [...entries]
        .reverse()
        .findIndex(entry => entry.kind === 'task' && entry.taskId === event.taskId && entry.status === 'running');
      if (index === -1) {
        return [
          ...entries,
          {
            kind: 'task',
            at: event.at,
            taskId: event.taskId,
            title: event.taskId,
            role: 'analyst',
            brief: '',
            status: event.status,
            summary: event.summary,
          },
        ];
      }
      const at = entries.length - 1 - index;
      const next = [...entries];
      const existing = next[at];
      if (existing.kind === 'task') next[at] = { ...existing, status: event.status, summary: event.summary };
      return next;
    }

    case 'think':
      return [...entries, { kind: 'think', at: event.at, taskId: event.taskId, text: event.text }];

    case 'tool.start':
      return [...entries, { kind: 'tool', at: event.at, taskId: event.taskId, tool: event.tool, input: event.input }];

    case 'tool.end': {
      const index = [...entries]
        .reverse()
        .findIndex(entry => entry.kind === 'tool' && entry.tool === event.tool && entry.content === undefined);
      if (index === -1) {
        return [
          ...entries,
          {
            kind: 'tool',
            at: event.at,
            taskId: event.taskId,
            tool: event.tool,
            input: {},
            content: event.content,
            ok: event.ok,
            elapsedMs: event.elapsedMs,
            spilledTo: event.spilledTo,
          },
        ];
      }
      const at = entries.length - 1 - index;
      const next = [...entries];
      const existing = next[at];
      if (existing.kind === 'tool') {
        next[at] = { ...existing, content: event.content, ok: event.ok, elapsedMs: event.elapsedMs, spilledTo: event.spilledTo };
      }
      return next;
    }

    case 'artifact.write':
      return [...entries, { kind: 'artifact', at: event.at, artifact: event.artifact }];

    case 'memory.write':
      return [...entries, { kind: 'memory', at: event.at, key: event.note.key, value: event.note.value }];

    case 'warning':
      return [...entries, { kind: 'warning', at: event.at, message: event.message }];

    case 'error':
      return [...entries, { kind: 'error', at: event.at, message: event.message }];

    case 'compaction':
      return [...entries, { kind: 'compaction', at: event.at, before: event.before, after: event.after, summary: event.summary }];

    case 'final':
      return [...entries, { kind: 'final', at: event.at, text: event.text }];

    case 'done':
      return [
        ...entries,
        {
          kind: 'done',
          at: event.at,
          reason: event.reason,
          steps: event.budget.steps,
          tokens: event.budget.tokens,
          costUsd: event.budget.costUsd,
        },
      ];

    default:
      // model.start / model.end / deltas / budget / approval / ask / delegate are
      // surfaced through the live card, the panels or the header — not the list.
      return entries;
  }
}

/* ─── Formatting ──────────────────────────────────────────────────────────── */

const ROLE_TONE: Record<AgentRole, string> = {
  orchestrator: 'text-sky-300 bg-sky-400/10 ring-sky-400/25',
  researcher: 'text-emerald-300 bg-emerald-400/10 ring-emerald-400/25',
  coder: 'text-orange-300 bg-orange-400/10 ring-orange-400/25',
  analyst: 'text-violet-300 bg-violet-400/10 ring-violet-400/25',
  writer: 'text-amber-300 bg-amber-400/10 ring-amber-400/25',
  reviewer: 'text-rose-300 bg-rose-400/10 ring-rose-400/25',
  critic: 'text-fuchsia-300 bg-fuchsia-400/10 ring-fuchsia-400/25',
};

function timeOf(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}

function payloadPreview(input: unknown): string {
  try {
    const json = JSON.stringify(input);
    if (!json || json === '{}') return '';
    return json.length > 180 ? `${json.slice(0, 180)}…` : json;
  } catch {
    return '';
  }
}

/* ─── Pieces ──────────────────────────────────────────────────────────────── */

function Stamp({ at, tone }: { at: number; tone?: string }) {
  return <span className={cn('shrink-0 font-mono text-[10px] tracking-tight text-white/25', tone)}>{timeOf(at)}</span>;
}

function PlanCard({ plan, at }: { plan: Plan; at: number }) {
  return (
    <div className="rounded-xl border border-sky-400/20 bg-sky-400/[0.04] p-3">
      <div className="mb-2 flex items-center gap-2">
        <ListChecks className="size-3.5 text-sky-300" />
        <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-sky-200/80">Plan</span>
        <Stamp at={at} />
      </div>
      {plan.definitionOfDone ? (
        <p className="mb-2 text-[12px] leading-relaxed text-white/55">
          <span className="text-white/35">done when </span>
          {plan.definitionOfDone}
        </p>
      ) : null}
      <ol className="space-y-1.5">
        {plan.tasks.map((task, index) => (
          <li key={task.id} className="flex items-start gap-2 text-[12px]">
            <span className="mt-0.5 font-mono text-[10px] text-white/25">{String(index + 1).padStart(2, '0')}</span>
            <span
              className={cn(
                'mt-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium ring-1',
                ROLE_TONE[task.role] ?? ROLE_TONE.analyst,
              )}
            >
              {task.role}
            </span>
            <span className="min-w-0 flex-1 text-white/75">
              {task.title}
              <span className="block text-[11px] text-white/40">{task.brief}</span>
            </span>
            {task.group > 0 ? (
              <span className="shrink-0 rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-white/35">
                g{task.group}
              </span>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

function TaskCard({ entry }: { entry: Extract<TimelineEntry, { kind: 'task' }> }) {
  const running = entry.status === 'running';
  return (
    <div
      className={cn(
        'rounded-xl border p-3 transition-colors',
        running ? 'border-orange-400/25 bg-orange-400/[0.04]' : 'border-white/8 bg-white/[0.02]',
      )}
    >
      <div className="flex items-center gap-2">
        {running ? (
          <Loader2 className="size-3.5 animate-spin text-orange-300" />
        ) : entry.status === 'done' ? (
          <CheckCircle2 className="size-3.5 text-emerald-400" />
        ) : (
          <XCircle className="size-3.5 text-rose-400" />
        )}
        <span className="truncate text-[12.5px] font-medium text-white/85">{entry.title}</span>
        <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-medium ring-1', ROLE_TONE[entry.role])}>
          {entry.role}
        </span>
        <span className="ml-auto shrink-0">
          <Stamp at={entry.at} />
        </span>
      </div>
      {entry.brief ? <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-relaxed text-white/40">{entry.brief}</p> : null}
      {entry.summary ? (
        <p className="mt-2 border-l-2 border-white/10 pl-2 text-[11.5px] leading-relaxed text-white/55">{entry.summary}</p>
      ) : null}
    </div>
  );
}

function ToolCard({ entry }: { entry: Extract<TimelineEntry, { kind: 'tool' }> }) {
  const pending = entry.content === undefined;
  const preview = payloadPreview(entry.input);

  return (
    <div
      className={cn(
        'rounded-xl border p-2.5',
        pending
          ? 'border-lime-400/25 bg-lime-400/[0.05]'
          : entry.ok === false
            ? 'border-rose-400/25 bg-rose-400/[0.05]'
            : 'border-white/8 bg-white/[0.02]',
      )}
    >
      <div className="flex items-center gap-2">
        <Terminal className={cn('size-3.5', pending ? 'text-lime-300' : 'text-white/40')} />
        <span className="font-mono text-[11.5px] text-white/80">{entry.tool}</span>
        {pending ? <Loader2 className="size-3 animate-spin text-lime-300/70" /> : null}
        {entry.elapsedMs !== undefined ? (
          <span className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-white/35">{entry.elapsedMs}ms</span>
        ) : null}
        <span className="ml-auto shrink-0">
          <Stamp at={entry.at} />
        </span>
      </div>

      {preview ? <pre className="mt-1.5 overflow-x-auto rounded bg-black/30 p-1.5 font-mono text-[10.5px] text-white/45">{preview}</pre> : null}

      {entry.content !== undefined ? (
        <details className="group mt-1.5">
          <summary className="cursor-pointer list-none text-[10.5px] uppercase tracking-[0.1em] text-white/30 transition-colors hover:text-white/55">
            {entry.ok === false ? 'error' : 'result'} · {entry.content.length} chars
          </summary>
          <pre className="mt-1.5 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-black/30 p-2 font-mono text-[10.5px] leading-relaxed text-white/55">
            {entry.content.length > 6_000 ? `${entry.content.slice(0, 6_000)}\n… (${entry.content.length - 6_000} more in the artifact)` : entry.content}
          </pre>
          {entry.spilledTo ? (
            <p className="mt-1 text-[10px] text-white/30">Full output saved as an artifact.</p>
          ) : null}
        </details>
      ) : null}
    </div>
  );
}

function ArtifactCard({ artifact, at }: { artifact: Artifact; at: number }) {
  const media = parseMediaArtifact(artifact);
  const isMedia = Boolean(media);

  return (
    <div className={cn('rounded-xl border p-2.5', isMedia ? 'border-fuchsia-400/25 bg-fuchsia-400/[0.05]' : 'border-cyan-400/25 bg-cyan-400/[0.05]')}>
      <div className="flex items-center gap-2">
        <FileCode2 className={cn('size-3.5', isMedia ? 'text-fuchsia-300' : 'text-cyan-300')} />
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-white/80">{artifact.name}</span>
        <span className="shrink-0 rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-white/35">
          {artifact.kind} · v{artifact.version}
        </span>
        <span className="shrink-0">
          <Stamp at={at} />
        </span>
      </div>

      {media ? (
        <div className="mt-2">
          {media.type === 'video' ? <VideoEmbed item={media.item} /> : <PlaylistPlayer title={media.title} items={media.items} />}
        </div>
      ) : null}
    </div>
  );
}

function AgentCard({ entry }: { entry: Extract<TimelineEntry, { kind: 'agent' }> }) {
  const label =
    entry.reason === 'pinned' ? 'Pinned' : entry.reason === 'auto' ? 'Routed by request' : 'No specialist matched';

  return (
    <div className="rounded-xl border border-lime-400/25 bg-lime-400/[0.05] p-2.5">
      <div className="flex items-center gap-2">
        <span className="grid size-6 place-items-center rounded bg-lime-400/15 font-mono text-[10px] text-lime-200">
          {entry.agentId.slice(0, 2).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[11.5px] text-white/85">{entry.name}</p>
          <p className="truncate text-[9.5px] text-white/35">
            {label}
            {entry.matched.length ? ` · ${entry.matched.slice(0, 4).join(', ')}` : ''}
          </p>
        </div>
        <span className="shrink-0">
          <Stamp at={entry.at} />
        </span>
      </div>
    </div>
  );
}

/* ─── The list ────────────────────────────────────────────────────────────── */

interface AgentTraceProps {
  entries: TimelineEntry[];
  /** Text of the model call currently streaming, if any. */
  streaming: { text: string; role: string; model: string; step: number } | null;
  autoScroll: boolean;
}

export const AgentTrace = memo(function AgentTrace({ entries, streaming, autoScroll }: AgentTraceProps) {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!autoScroll) return;
    bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [entries.length, streaming?.text.length, autoScroll]);

  return (
    <div className="space-y-2">
      {entries.map((entry, index) => {
        switch (entry.kind) {
          case 'agent':
            return <AgentCard key={index} entry={entry} />;
          case 'plan':
            return <PlanCard key={index} plan={entry.plan} at={entry.at} />;

          case 'task':
            return <TaskCard key={index} entry={entry} />;

          case 'think':
            return (
              <div key={index} className="flex gap-2 rounded-xl border border-white/6 bg-white/[0.015] px-3 py-2">
                <Brain className="mt-0.5 size-3.5 shrink-0 text-violet-300/70" />
                <p className="min-w-0 flex-1 text-[11.5px] italic leading-relaxed text-white/45">{entry.text}</p>
                <Stamp at={entry.at} />
              </div>
            );

          case 'tool':
            return <ToolCard key={index} entry={entry} />;

          case 'artifact':
            return <ArtifactCard key={index} artifact={entry.artifact} at={entry.at} />;

          case 'memory':
            return (
              <div key={index} className="flex items-start gap-2 rounded-xl border border-white/6 bg-white/[0.015] px-3 py-2">
                <GitBranch className="mt-0.5 size-3.5 shrink-0 text-white/30" />
                <p className="min-w-0 flex-1 text-[11.5px] text-white/50">
                  <span className="font-mono text-white/70">[{entry.key}]</span> {entry.value}
                </p>
                <Stamp at={entry.at} />
              </div>
            );

          case 'warning':
            return (
              <div key={index} className="flex items-start gap-2 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-300" />
                <p className="min-w-0 flex-1 text-[11.5px] leading-relaxed text-amber-100/80">{entry.message}</p>
                <Stamp at={entry.at} />
              </div>
            );

          case 'error':
            return (
              <div key={index} className="flex items-start gap-2 rounded-xl border border-rose-400/30 bg-rose-400/[0.07] px-3 py-2">
                <XCircle className="mt-0.5 size-3.5 shrink-0 text-rose-300" />
                <p className="min-w-0 flex-1 text-[11.5px] leading-relaxed text-rose-100/85">{entry.message}</p>
                <Stamp at={entry.at} />
              </div>
            );

          case 'compaction':
            return (
              <div key={index} className="flex items-start gap-2 rounded-xl border border-white/8 bg-white/[0.02] px-3 py-2">
                <CircleDashed className="mt-0.5 size-3.5 shrink-0 text-white/30" />
                <p className="min-w-0 flex-1 text-[11px] text-white/45">
                  Context compacted — {entry.before.toLocaleString()} → {entry.after.toLocaleString()} chars.{' '}
                  <span className="text-white/30">{entry.summary}</span>
                </p>
                <Stamp at={entry.at} />
              </div>
            );

          case 'final':
            return (
              <div key={index} className="rounded-xl border border-emerald-400/30 bg-emerald-400/[0.06] p-3">
                <div className="mb-2 flex items-center gap-2">
                  <Sparkles className="size-3.5 text-emerald-300" />
                  <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-emerald-200/80">Answer</span>
                  <Stamp at={entry.at} />
                </div>
                <div className="whitespace-pre-wrap text-[13px] leading-relaxed text-white/85">{entry.text}</div>
              </div>
            );

          case 'done':
            return (
              <div key={index} className="flex items-center gap-2 px-1 py-2 text-[11px] text-white/35">
                <ArrowRight className="size-3" />
                <span>
                  Ended: <span className="text-white/60">{entry.reason}</span> · {entry.steps} steps ·{' '}
                  {entry.tokens.toLocaleString()} tokens
                  {entry.costUsd > 0 ? ` · $${entry.costUsd.toFixed(4)}` : ''}
                </span>
                <Stamp at={entry.at} />
              </div>
            );

          default:
            return null;
        }
      })}

      {streaming ? (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
          <div className="mb-1.5 flex items-center gap-2">
            <Loader2 className="size-3.5 animate-spin text-white/50" />
            <span className="text-[11px] text-white/50">
              {streaming.role} · step {streaming.step + 1}
            </span>
            <span className="font-mono text-[10px] text-white/25">{streaming.model}</span>
          </div>
          <p className="whitespace-pre-wrap font-mono text-[11.5px] leading-relaxed text-white/60">
            {streaming.text.slice(-2_000)}
            <span className="ml-0.5 inline-block h-3 w-1.5 animate-pulse bg-lime-300/80 align-text-bottom" />
          </p>
        </div>
      ) : null}

      <div ref={bottomRef} />
    </div>
  );
});
