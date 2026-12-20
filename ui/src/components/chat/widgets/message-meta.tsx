'use client';

/**
 * MessageMeta — the quiet telemetry under an answer.
 *
 * Three things live here, all optional and all deliberately understated:
 *   • a tool chip ("web_search + wikipedia") — hidden entirely when the agent
 *     ran no tools, because an empty chip is noise
 *   • an amber degraded-data strip when some live layer failed this turn
 *   • a dim "model · 1.2s" line
 *
 * The degraded strip names the layer that failed when it is one the user chose
 * to rely on. "documents" is the Document RAG layer: saying "this may come from
 * model knowledge" is true but unhelpful when the user specifically asked about
 * a file they uploaded, so that case says so instead.
 *
 * The spec is explicit that `agentPlannedBy` must never reach users: it says
 * whether a model or a fallback chose the tools, which is internal plumbing.
 * It is not rendered here at all — not hidden with CSS, simply absent.
 */

// classic JSX transform in the test runner needs React in scope
import React, {useState} from 'react';
import {AlertTriangle, Puzzle, X} from 'lucide-react';
import {cn} from '@/lib/utils';

interface MessageMetaProps {
  modelUsed?: string;
  responseTime?: string;
  agentTools?: string[];
  degradedLayers?: string[];
  /** The precise cause behind a degraded sign-in (PROJECT_MISMATCH, …). */
  identityCode?: string;
  /** Why this model answered: 'requested' | 'auto' | 'fallback'. */
  routeReason?: 'requested' | 'auto' | 'fallback';
  className?: string;
}

/** "8123ms" → "8.1s"; anything unexpected is shown verbatim. */
export function formatResponseTime(raw: string | undefined): string | null {
  if (!raw) return null;
  // Normalise to seconds first, then pick the unit that reads well.
  const ms = /^(\d+(?:\.\d+)?)\s*ms$/i.exec(raw.trim());
  const secs = /^(\d+(?:\.\d+)?)\s*s$/i.exec(raw.trim());
  const total = ms ? Number(ms[1]) / 1000 : secs ? Number(secs[1]) : null;
  if (total === null) return raw.trim() || null;

  // Under a second still reads better as milliseconds.
  if (total < 1) return `${Math.round(total * 1000)}ms`;
  if (total < 60) return `${total.toFixed(1)}s`;

  const minutes = Math.floor(total / 60);
  const rest = Math.round(total % 60);
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}

export function MessageMeta({
  modelUsed,
  responseTime,
  agentTools,
  degradedLayers,
  identityCode,
  routeReason,
  className,
}: MessageMetaProps) {
  const [dismissed, setDismissed] = useState(false);

  const tools = (agentTools ?? []).filter(Boolean);
  const latency = formatResponseTime(responseTime);
  const degraded = (degradedLayers ?? []).filter(Boolean);
  const showDegraded = degraded.length > 0 && !dismissed;
  /*
   * Layers whose failure changes what the user should do next get their own
   * wording rather than the generic strip.
   *
   * `identity` comes first: the backend could not check the sign-in, so it
   * answered anonymously. Nothing is lost from the account, but this reply was
   * written without the user's memory, documents or history — and without
   * saying so it just looks like SOHAM forgot them.
   */
  const identityDegraded = degraded.includes('identity');
  const documentsFailed = degraded.includes('documents');
  /*
   * The wording changed with the behaviour. This strip used to promise that
   * "your saved memory and history" had been skipped — but the device's memory
   * and the browser's own conversation are read on a degraded turn (that is the
   * whole point of the fix), and what is genuinely missing is the *account's*
   * stored copy, which only a verified sign-in can unlock.
   */
  const degradedCopy = identityDegraded
    ? "Your sign-in couldn't be verified just now, so this answer used only what is saved on this device. Your account's saved memory was not read."
    : documentsFailed
      ? 'Your documents could not be searched this time — this answer does not use them.'
      : 'Some live data was unavailable — this answer may come from model knowledge.';

  // Nothing worth saying: no empty shells in the layout.
  if (tools.length === 0 && !showDegraded && !modelUsed && !latency) return null;

  return (
    <div className={cn('not-prose mt-2.5 space-y-2', className)}>
      {showDegraded && (
        <div
          className="flex items-start gap-2 rounded-md border-l-[3px] border-amber-500/70 bg-amber-500/[0.07] py-1.5 pl-2.5 pr-1.5 text-[11px] text-amber-700 dark:text-amber-300"
          role="status"
          // The machine reason, on hover: "couldn't be verified" is not
          // something anyone can act on, and this is where support looks first.
          title={identityDegraded && identityCode ? `Identity: ${identityCode}` : undefined}
        >
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          <p className="min-w-0 flex-1 leading-snug">{degradedCopy}</p>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="shrink-0 rounded p-0.5 transition-colors hover:bg-amber-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label="Dismiss notice"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      )}

      {(tools.length > 0 || modelUsed || latency) && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-muted-foreground">
          {tools.length > 0 && (
            <span
              className="inline-flex items-center gap-1 rounded-[10px] border border-border/60 bg-muted/50 px-2 py-0.5"
              // Full names on hover: the chip is truncated on narrow screens.
              title={`Tools used: ${tools.join(', ')}`}
            >
              <Puzzle className="h-3 w-3" aria-hidden="true" />
              {tools.join(' + ')}
            </span>
          )}
          {modelUsed && (
            <span className="inline-flex items-center gap-1">
              <span className="truncate">{modelUsed}</span>
              {/*
                * A fallback is worth one word: it explains a slow reply and a
                * change of voice. `auto` stays silent — the router picking a
                * model is the normal case, not news.
                */}
              {routeReason === 'fallback' && (
                <span
                  className="rounded-[10px] border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300"
                  title="The first-choice model did not answer, so a backup model wrote this reply."
                >
                  backup model
                </span>
              )}
            </span>
          )}
          {modelUsed && latency && <span aria-hidden="true">·</span>}
          {latency && <span className="tabular-nums">{latency}</span>}
        </div>
      )}
    </div>
  );
}
