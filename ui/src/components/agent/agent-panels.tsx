'use client';

/**
 * The panels around the trace: budget, tasks, artifacts, memory, models, sessions.
 *
 * ── What each one is for ───────────────────────────────────────────────────
 *
 *   • **Budget** — the ceilings, and how close the run is to each. A person
 *     watching an agent spend money should be able to see the meter, not discover
 *     the total afterwards.
 *   • **Tasks** — the plan and its status, so "what is it doing" has an answer
 *     that is not "reading the trace".
 *   • **Artifacts** — the deliverables, readable and copyable without the run.
 *   • **Memory** — what the agents have agreed on. This is the shared board, and
 *     seeing it is how you catch a wrong assumption early.
 *   • **Models** — keys, model choice, and the limits those unlock.
 *   • **Sessions** — runs on this device, resumable.
 */

import { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Gauge,
  KeyRound,
  Layers,
  ListTree,
  Plus,
  Settings2,
  Trash2,
  AlertTriangle,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import { maskKey, MODEL_CATALOG, modelsFor, type KeyMap } from '@/lib/agent/models';
import type { AgentLimits, Artifact, BudgetSnapshot, MemoryNote, ModelChain, Plan, ProviderId, PersistedSession } from '@/lib/agent/types';
import { parseMediaArtifact } from '@/lib/agent/media';
import { PlaylistPlayer, VideoEmbed } from './media-embed';

/* ─── Budget ──────────────────────────────────────────────────────────────── */

function Meter({ label, value, max, suffix }: { label: string; value: number; max: number; suffix?: string }) {
  const ratio = max > 0 ? Math.min(1, value / max) : 0;
  const tone = ratio > 0.9 ? 'bg-rose-400' : ratio > 0.7 ? 'bg-amber-400' : 'bg-lime-400';
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between text-[10.5px]">
        <span className="text-white/40">{label}</span>
        <span className="font-mono text-white/60">
          {value.toLocaleString()}
          {max > 0 ? ` / ${max.toLocaleString()}` : ''}
          {suffix ? ` ${suffix}` : ''}
        </span>
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-white/8">
        <div className={cn('h-full rounded-full transition-[width] duration-500', tone)} style={{ width: `${Math.max(2, ratio * 100)}%` }} />
      </div>
    </div>
  );
}

export function BudgetPanel({ budget, limits }: { budget: BudgetSnapshot; limits: AgentLimits }) {
  return (
    <div className="space-y-3">
      <Meter label="Steps" value={budget.steps} max={limits.maxTotalSteps} />
      <Meter label="Tokens" value={budget.tokens} max={limits.maxTokens} />
      <Meter label="Cost" value={Number(budget.costUsd.toFixed(4))} max={limits.maxCostUsd} suffix="USD" />
      <Meter label="Time" value={Math.round(budget.elapsedMs / 1000)} max={Math.round(limits.maxWallClockMs / 1000)} suffix="s" />
      <div className="flex items-center justify-between rounded-lg border border-white/8 bg-white/[0.02] px-2.5 py-2 text-[10.5px] text-white/45">
        <span className="flex items-center gap-1.5">
          <Gauge className="size-3" /> model calls
        </span>
        <span className="font-mono text-white/70">{budget.calls}</span>
      </div>
      <p className="text-[10px] leading-relaxed text-white/25">
        Limits are enforced in the loop, not by the prompt. A run stops at the ceiling even if the model wants to
        continue.
      </p>
    </div>
  );
}

/* ─── Tasks ───────────────────────────────────────────────────────────────── */

export function TaskBoard({ plan }: { plan: Plan | null }) {
  if (!plan) {
    return <p className="text-[11.5px] text-white/35">No plan yet. The lead agent writes one before any work starts.</p>;
  }

  return (
    <div className="space-y-2">
      <p className="text-[11px] leading-relaxed text-white/45">
        <span className="text-white/30">goal </span>
        {plan.goal}
      </p>
      {plan.tasks.map(task => (
        <div key={task.id} className="rounded-lg border border-white/8 bg-white/[0.02] p-2">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'size-1.5 rounded-full',
                task.status === 'done'
                  ? 'bg-emerald-400'
                  : task.status === 'running'
                    ? 'animate-pulse bg-orange-400'
                    : task.status === 'failed'
                      ? 'bg-rose-400'
                      : 'bg-white/20',
              )}
            />
            <span className="min-w-0 flex-1 truncate text-[11.5px] text-white/75">{task.title}</span>
            <span className="font-mono text-[9.5px] uppercase tracking-wider text-white/25">{task.role}</span>
          </div>
          <p className="mt-1 line-clamp-2 text-[10.5px] leading-relaxed text-white/35">{task.brief}</p>
        </div>
      ))}
    </div>
  );
}

/* ─── Artifacts ───────────────────────────────────────────────────────────── */

export function ArtifactPanel({ artifacts }: { artifacts: Artifact[] }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const selected = useMemo(
    () => artifacts.find(artifact => artifact.id === selectedId) ?? artifacts[artifacts.length - 1] ?? null,
    [artifacts, selectedId],
  );

  /**
   * A video artifact is not text, so the default `<pre>` would show a wall of
   * JSON where a player belongs. Parsing decides which of the two it is, and an
   * unparsable media artifact falls back to the text view rather than nothing.
   */
  const media = useMemo(() => (selected ? parseMediaArtifact(selected) : null), [selected]);

  if (artifacts.length === 0) {
    return <p className="text-[11.5px] text-white/35">Nothing produced yet. Artifacts appear here as agents write them.</p>;
  }

  const copy = async () => {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(selected.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    } catch {
      /* clipboard blocked; the text is still selectable */
    }
  };

  const download = () => {
    if (!selected) return;
    const blob = new Blob([selected.content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = selected.name.split('/').pop() ?? 'artifact.txt';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-2">
      <div className="max-h-32 space-y-1 overflow-auto">
        {artifacts.map(artifact => (
          <button
            key={artifact.id}
            type="button"
            onClick={() => setSelectedId(artifact.id)}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] transition-colors',
              selected?.id === artifact.id ? 'bg-white/8 text-white/85' : 'text-white/50 hover:bg-white/5',
            )}
          >
            <span className="min-w-0 flex-1 truncate font-mono">{artifact.name}</span>
            <span className="shrink-0 text-[9.5px] text-white/25">v{artifact.version}</span>
          </button>
        ))}
      </div>

      {selected ? (
        <div className="rounded-lg border border-white/8 bg-black/30">
          <div className="flex items-center gap-1.5 border-b border-white/6 px-2 py-1.5">
            <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-white/50">{selected.name}</span>
            <button type="button" onClick={copy} className="rounded p-1 text-white/40 hover:bg-white/10 hover:text-white/80" title="Copy">
              {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
            </button>
            <button type="button" onClick={download} className="rounded p-1 text-white/40 hover:bg-white/10 hover:text-white/80" title="Download">
              <Download className="size-3" />
            </button>
          </div>
          {media ? (
            <div className="p-2">
              {media.type === 'video' ? (
                <VideoEmbed item={media.item} />
              ) : (
                <PlaylistPlayer title={media.title} items={media.items} />
              )}
            </div>
          ) : (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap p-2 font-mono text-[10.5px] leading-relaxed text-white/65">
              {selected.content}
            </pre>
          )}
        </div>
      ) : null}
    </div>
  );
}

/* ─── Memory ──────────────────────────────────────────────────────────────── */

export function MemoryPanel({ notes }: { notes: MemoryNote[] }) {
  if (notes.length === 0) {
    return <p className="text-[11.5px] text-white/35">The shared board is empty. Agents write decisions and facts here.</p>;
  }

  return (
    <div className="space-y-1.5">
      {[...notes].reverse().map(note => (
        <div key={note.id} className="rounded-lg border border-white/8 bg-white/[0.02] p-2">
          <div className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-lime-200/70">{note.key}</span>
            <span className="shrink-0 text-[9px] uppercase tracking-wider text-white/20">{note.author}</span>
          </div>
          <p className="mt-1 whitespace-pre-wrap text-[11px] leading-relaxed text-white/55">{note.value}</p>
        </div>
      ))}
    </div>
  );
}

/* ─── Models and keys ─────────────────────────────────────────────────────── */

const PROVIDERS: Array<{ id: Exclude<ProviderId, 'soham'>; label: string; hint: string }> = [
  { id: 'google', label: 'Google AI Studio', hint: 'AIza…' },
  { id: 'groq', label: 'Groq', hint: 'gsk_…' },
  { id: 'openrouter', label: 'OpenRouter', hint: 'sk-or-…' },
];

export function ModelPanel({
  keys,
  onKeys,
  chain,
  overrides,
  onOverride,
  limits,
  onLimits,
  tier,
  onProbe,
  discovered,
}: {
  keys: KeyMap;
  onKeys: (keys: KeyMap) => void;
  chain: ModelChain;
  overrides: Record<string, string | undefined>;
  onOverride: (role: 'orchestrator' | 'worker' | 'reviewer', id: string) => void;
  limits: AgentLimits;
  onLimits: (patch: Partial<AgentLimits>) => void;
  tier: 'hosted' | 'byok';
  onProbe: () => void;
  discovered: Partial<Record<ProviderId, string[]>>;
}) {
  const [reveal, setReveal] = useState<Record<string, boolean>>({});

  return (
    <div className="space-y-4">
      <div>
        <div className="mb-2 flex items-center gap-1.5">
          <KeyRound className="size-3 text-white/40" />
          <span className="text-[10.5px] font-medium uppercase tracking-[0.12em] text-white/40">Your keys</span>
          <span
            className={cn(
              'ml-auto rounded px-1.5 py-0.5 font-mono text-[9px] ring-1',
              tier === 'byok' ? 'bg-lime-400/10 text-lime-300 ring-lime-400/25' : 'bg-white/5 text-white/40 ring-white/10',
            )}
          >
            {tier === 'byok' ? 'own models' : 'hosted'}
          </span>
        </div>

        <div className="space-y-2">
          {PROVIDERS.map(provider => (
            <div key={provider.id}>
              <label className="mb-1 block text-[10px] text-white/35">{provider.label}</label>
              <div className="relative">
                <input
                  type={reveal[provider.id] ? 'text' : 'password'}
                  value={keys[provider.id] ?? ''}
                  placeholder={provider.hint}
                  onChange={event => onKeys({ ...keys, [provider.id]: event.target.value.trim() || undefined })}
                  spellCheck={false}
                  className="w-full rounded-md border border-white/10 bg-black/40 px-2 py-1.5 pr-14 font-mono text-[11px] text-white/80 outline-none transition-colors placeholder:text-white/20 focus:border-lime-400/40"
                />
                <button
                  type="button"
                  onClick={() => setReveal(current => ({ ...current, [provider.id]: !current[provider.id] }))}
                  className="absolute right-1 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-[9px] uppercase tracking-wider text-white/30 hover:text-white/70"
                >
                  {reveal[provider.id] ? 'hide' : 'show'}
                </button>
              </div>
            </div>
          ))}
        </div>

        <p className="mt-2 flex items-start gap-1.5 text-[10px] leading-relaxed text-white/30">
          <AlertTriangle className="mt-0.5 size-3 shrink-0 text-amber-400/60" />
          Keys are stored on this device only and sent directly to the provider — never to SOHAM. Supplying one raises
          every limit: more tasks, parallel workers, a bigger budget.
        </p>

        <button
          type="button"
          onClick={onProbe}
          className="mt-2 w-full rounded-md border border-white/10 bg-white/[0.03] px-2 py-1.5 text-[10.5px] text-white/60 transition-colors hover:border-white/20 hover:text-white/90"
        >
          Check which models these keys can reach
        </button>
      </div>

      <div>
        <div className="mb-2 flex items-center gap-1.5">
          <Layers className="size-3 text-white/40" />
          <span className="text-[10.5px] font-medium uppercase tracking-[0.12em] text-white/40">Roles</span>
        </div>
        {(['orchestrator', 'worker', 'reviewer'] as const).map(role => {
          const options = MODEL_CATALOG.filter(model => keys[model.provider]);
          const current = overrides[role] ?? chain[role].id;
          return (
            <div key={role} className="mb-2">
              <label className="mb-1 flex items-center justify-between text-[10px] text-white/35">
                <span>{role === 'orchestrator' ? 'Lead (plans, reviews, answers)' : role === 'worker' ? 'Worker (does the work)' : 'Reviewer (second opinion)'}</span>
                {discovered[chain[role].provider]?.length ? (
                  <span className="text-white/20">{discovered[chain[role].provider]!.length} live</span>
                ) : null}
              </label>
              <select
                value={current}
                onChange={event => onOverride(role, event.target.value)}
                className="w-full rounded-md border border-white/10 bg-black/40 px-2 py-1.5 text-[11px] text-white/75 outline-none focus:border-lime-400/40"
              >
                <option value={chain[role].id}>{chain[role].label}</option>
                {options
                  .filter(model => model.id !== chain[role].id)
                  .map(model => (
                    <option key={model.id} value={model.id}>
                      {model.label}
                    </option>
                  ))}
                {(discovered[chain[role].provider] ?? [])
                  .filter(id => !MODEL_CATALOG.some(model => model.id === id))
                  .map(id => (
                    <option key={id} value={id}>
                      {id} (live)
                    </option>
                  ))}
              </select>
            </div>
          );
        })}
        <p className="text-[10px] leading-relaxed text-white/25">
          {tier === 'byok'
            ? `A wrong or retired model id falls back to the next one instead of failing the run.`
            : 'No keys yet — runs use the hosted router, with smaller limits.'}
        </p>
      </div>

      <div>
        <div className="mb-2 flex items-center gap-1.5">
          <Settings2 className="size-3 text-white/40" />
          <span className="text-[10.5px] font-medium uppercase tracking-[0.12em] text-white/40">Limits</span>
        </div>
        {(
          [
            { key: 'maxTasks', label: 'Tasks in the plan', min: 1, max: 12, step: 1 },
            { key: 'maxStepsPerTask', label: 'Steps per task', min: 1, max: 20, step: 1 },
            { key: 'maxParallel', label: 'Parallel workers', min: 1, max: 4, step: 1 },
          ] as const
        ).map(slider => (
          <div key={slider.key} className="mb-2">
            <label className="mb-1 flex items-center justify-between text-[10px] text-white/35">
              <span>{slider.label}</span>
              <span className="font-mono text-white/60">{limits[slider.key]}</span>
            </label>
            <input
              type="range"
              min={slider.min}
              max={slider.max}
              step={slider.step}
              value={limits[slider.key]}
              onChange={event => onLimits({ [slider.key]: Number(event.target.value) })}
              className="h-1 w-full cursor-pointer appearance-none rounded-full bg-white/10 accent-lime-400"
            />
          </div>
        ))}
      </div>
    </div>
  );
}

/* ─── Sessions ────────────────────────────────────────────────────────────── */

export function SessionList({
  sessions,
  activeId,
  onSelect,
  onDelete,
  onNew,
}: {
  sessions: PersistedSession[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onNew: () => void;
}) {
  return (
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={onNew}
        className="flex w-full items-center gap-1.5 rounded-md border border-dashed border-white/12 px-2 py-1.5 text-[10.5px] text-white/50 transition-colors hover:border-lime-400/30 hover:text-white/80"
      >
        <Plus className="size-3" /> New run
      </button>

      {sessions.length === 0 ? (
        <p className="px-1 pt-1 text-[10px] leading-relaxed text-white/25">
          Sessions are kept on this device. Nothing here is uploaded.
        </p>
      ) : null}

      {sessions.map(session => (
        <div
          key={session.id}
          className={cn(
            'group flex items-center gap-1 rounded-md px-1.5 py-1 transition-colors',
            session.id === activeId ? 'bg-white/8' : 'hover:bg-white/5',
          )}
        >
          <button type="button" onClick={() => onSelect(session.id)} className="min-w-0 flex-1 text-left">
            <span className="block truncate text-[10.5px] text-white/65">{session.title}</span>
            <span className="block truncate font-mono text-[9px] text-white/25">
              {new Date(session.updatedAt).toLocaleTimeString()} · {session.budget.steps} steps · {session.status}
            </span>
          </button>
          <button
            type="button"
            onClick={() => onDelete(session.id)}
            className="rounded p-1 text-white/0 transition-colors group-hover:text-white/30 hover:!text-rose-300"
            title="Delete"
          >
            <Trash2 className="size-3" />
          </button>
        </div>
      ))}

      <div className="pt-1">
        <p className="flex items-center gap-1 text-[9.5px] text-white/20">
          <ListTree className="size-2.5" /> {sessions.length} on this device
        </p>
      </div>
    </div>
  );
}

export { maskKey, modelsFor };
