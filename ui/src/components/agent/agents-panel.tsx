'use client';

/**
 * The agents shelf.
 *
 * ── What "managing agents" actually means here ────────────────────────────
 *
 * Three actions, in order of how often they are used:
 *
 *   1. **Let the router choose** (the default). The panel then shows which agent a
 *      goal *would* route to, so the choice is never invisible.
 *   2. **Pin one agent.** For when the person knows better than the keyword
 *      matcher — pinning also disables routing for that run only.
 *   3. **Write your own.** A name, the phrases that should call it, and the voice
 *      it should speak in. Stored on the device, listed with the built-ins, and
 *      routed by the same deterministic matcher.
 *
 * ── Why profiles are shown in full ────────────────────────────────────────
 *
 * An agent that hides its triggers cannot be debugged: when the wrong one runs,
 * the fix is visible in the phrase list. So the trigger chips, the tool list and
 * (for study agents) the curriculum are all one click away rather than buried.
 */

import { useMemo, useState } from 'react';
import { ChevronDown, Plus, Sparkles, Target, Trash2, Wand2 } from 'lucide-react';

import { cn } from '@/lib/utils';
import type { AgentProfile, CustomAgent } from '@/lib/agent/agents';
import type { RouteResult } from '@/lib/agent/agents';

interface AgentsPanelProps {
  agents: AgentProfile[];
  /** `null` means the router decides. */
  selectedId: string | null;
  autoRoute: boolean;
  onSelect: (id: string | null) => void;
  onAutoRoute: (enabled: boolean) => void;
  /** What the router would pick for the goal currently in the composer. */
  preview: RouteResult | null;
  customs: CustomAgent[];
  onCreate: (draft: Omit<CustomAgent, 'id' | 'createdAt'>) => void;
  onDelete: (id: string) => void;
}

export function AgentsPanel({
  agents,
  selectedId,
  autoRoute,
  onSelect,
  onAutoRoute,
  preview,
  onCreate,
  onDelete,
}: AgentsPanelProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const selected = useMemo(() => agents.find(agent => agent.id === selectedId) ?? null, [agents, selectedId]);

  return (
    <div className="space-y-2">
      {/* Auto vs pinned */}
      <div className="rounded-lg border border-white/8 bg-white/[0.02] p-2">
        <label className="flex cursor-pointer items-start gap-2">
          <input
            type="checkbox"
            checked={autoRoute}
            onChange={event => onAutoRoute(event.target.checked)}
            className="mt-0.5 size-3 accent-lime-400"
          />
          <span className="min-w-0">
            <span className="flex items-center gap-1 text-[11px] text-white/75">
              <Wand2 className="size-3 text-lime-300" /> Choose per request
            </span>
            <span className="mt-0.5 block text-[10px] leading-relaxed text-white/30">
              {autoRoute
                ? preview
                  ? `This goal routes to ${preview.agent.name}${preview.matched.length ? ` (${preview.matched.slice(0, 3).join(', ')})` : ''}.`
                  : 'Type a goal and the matching agent is shown here before you run.'
                : selected
                  ? `Pinned to ${selected.name} until you unpin it.`
                  : 'Routing is off and nothing is pinned — the generalist runs.'}
            </span>
          </span>
        </label>
      </div>

      {/* The shelf */}
      <ul className="space-y-1">
        {agents.map(agent => {
          const isSelected = selectedId === agent.id;
          const isPreview = !selectedId && preview?.agent.id === agent.id;
          const open = openId === agent.id;

          return (
            <li key={agent.id} className="rounded-md border border-transparent">
              <div
                className={cn(
                  'flex items-center gap-2 rounded-md px-1.5 py-1.5 transition-colors',
                  isSelected ? 'bg-lime-400/10 ring-1 ring-lime-400/25' : isPreview ? 'bg-white/[0.04]' : 'hover:bg-white/[0.03]',
                )}
              >
                <span className="grid size-7 shrink-0 place-items-center rounded-md bg-white/5 font-mono text-[10px] text-white/55">
                  {agent.glyph}
                </span>
                <button
                  type="button"
                  onClick={() => onSelect(isSelected ? null : agent.id)}
                  className="min-w-0 flex-1 text-left"
                  title={isSelected ? 'Unpin' : 'Pin this agent'}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[11.5px] text-white/80">{agent.name}</span>
                    {isPreview ? <Sparkles className="size-2.5 shrink-0 text-lime-300" /> : null}
                    {!agent.builtin ? (
                      <span className="shrink-0 rounded bg-white/8 px-1 text-[8.5px] uppercase tracking-wide text-white/40">yours</span>
                    ) : null}
                  </span>
                  <span className="block truncate text-[9.5px] text-white/30">{agent.tagline}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setOpenId(open ? null : agent.id)}
                  className="shrink-0 rounded p-1 text-white/30 hover:bg-white/8 hover:text-white/70"
                  title="Details"
                >
                  <ChevronDown className={cn('size-3 transition-transform', open && 'rotate-180')} />
                </button>
              </div>

              {open ? (
                <div className="mt-1 space-y-1.5 rounded-md bg-black/30 p-2">
                  <p className="text-[10.5px] leading-relaxed text-white/45">{agent.description}</p>

                  <div className="flex flex-wrap gap-1">
                    {agent.tools && agent.tools.length > 0 ? (
                      agent.tools.slice(0, 8).map(tool => (
                        <span key={tool} className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[9px] text-white/40">
                          {tool}
                        </span>
                      ))
                    ) : (
                      <span className="text-[9.5px] text-white/25">Uses every tool its role allows.</span>
                    )}
                  </div>

                  {agent.triggers.length > 0 ? (
                    <div>
                      <p className="mb-0.5 text-[9px] uppercase tracking-[0.14em] text-white/25">Called by</p>
                      <div className="flex flex-wrap gap-1">
                        {agent.triggers.slice(0, 14).map(trigger => (
                          <span key={trigger} className="rounded bg-white/5 px-1.5 py-0.5 text-[9px] text-white/45">
                            {trigger}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {agent.curriculum ? (
                    <div>
                      <p className="mb-0.5 text-[9px] uppercase tracking-[0.14em] text-white/25">
                        {agent.curriculum.label} · {agent.curriculum.subjects.length} subjects
                      </p>
                      <p className="text-[9.5px] leading-relaxed text-white/35">
                        {agent.curriculum.subjects.slice(0, 6).map(subject => subject.subject).join(' · ')}
                        {agent.curriculum.subjects.length > 6 ? ' …' : ''}
                      </p>
                    </div>
                  ) : null}

                  <details className="group">
                    <summary className="cursor-pointer list-none text-[9px] uppercase tracking-[0.14em] text-white/25 hover:text-white/45">
                      Voice
                    </summary>
                    <p className="mt-1 whitespace-pre-wrap text-[10px] leading-relaxed text-white/40">{agent.voice}</p>
                  </details>

                  {!agent.builtin ? (
                    <button
                      type="button"
                      onClick={() => onDelete(agent.id)}
                      className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[9.5px] text-rose-300/70 hover:bg-rose-400/10 hover:text-rose-200"
                    >
                      <Trash2 className="size-2.5" /> Delete this agent
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {/* Create */}
      {creating ? (
        <CreateAgentForm
          onCancel={() => setCreating(false)}
          onCreate={draft => {
            onCreate(draft);
            setCreating(false);
          }}
        />
      ) : (
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-white/12 py-1.5 text-[10.5px] text-white/40 transition-colors hover:border-lime-400/30 hover:text-white/75"
        >
          <Plus className="size-3" /> Write your own agent
        </button>
      )}
    </div>
  );
}

/* ─── Create form ─────────────────────────────────────────────────────────── */

function CreateAgentForm({
  onCreate,
  onCancel,
}: {
  onCreate: (draft: Omit<CustomAgent, 'id' | 'createdAt'>) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [triggers, setTriggers] = useState('');
  const [voice, setVoice] = useState('');

  const valid = name.trim().length > 1 && triggers.trim().length > 1;

  return (
    <div className="space-y-1.5 rounded-lg border border-lime-400/20 bg-lime-400/[0.04] p-2">
      <div className="flex items-center gap-1 text-[10px] uppercase tracking-[0.12em] text-lime-200/70">
        <Target className="size-3" /> New agent
      </div>

      <input
        value={name}
        onChange={event => setName(event.target.value)}
        placeholder="Name — e.g. Interview Coach"
        className="w-full rounded border border-white/10 bg-black/40 px-2 py-1 text-[11px] text-white/85 outline-none focus:border-lime-400/40"
      />
      <input
        value={tagline}
        onChange={event => setTagline(event.target.value)}
        placeholder="One line on what it does"
        className="w-full rounded border border-white/10 bg-black/40 px-2 py-1 text-[11px] text-white/85 outline-none focus:border-lime-400/40"
      />
      <input
        value={triggers}
        onChange={event => setTriggers(event.target.value)}
        placeholder="Called by: interview, mock round, hr round"
        className="w-full rounded border border-white/10 bg-black/40 px-2 py-1 text-[11px] text-white/85 outline-none focus:border-lime-400/40"
      />
      <textarea
        value={voice}
        onChange={event => setVoice(event.target.value)}
        rows={3}
        placeholder="How it should talk and what it must always do…"
        className="w-full resize-y rounded border border-white/10 bg-black/40 px-2 py-1 text-[11px] leading-relaxed text-white/85 outline-none focus:border-lime-400/40"
      />

      <div className="flex gap-1.5">
        <button
          type="button"
          disabled={!valid}
          onClick={() =>
            onCreate({
              name: name.trim(),
              tagline: tagline.trim() || 'A custom agent',
              voice: voice.trim(),
              triggers: triggers.split(',').map(trigger => trigger.trim()).filter(Boolean),
            })
          }
          className="rounded bg-lime-400/15 px-2.5 py-1 text-[10.5px] text-lime-200 ring-1 ring-lime-400/30 hover:bg-lime-400/25 disabled:opacity-40"
        >
          Save agent
        </button>
        <button type="button" onClick={onCancel} className="rounded px-2 py-1 text-[10.5px] text-white/40 hover:text-white/70">
          Cancel
        </button>
      </div>

      <p className="text-[9px] leading-relaxed text-white/25">
        Stored on this device only. The name and the trigger phrases are all the router needs.
      </p>
    </div>
  );
}
