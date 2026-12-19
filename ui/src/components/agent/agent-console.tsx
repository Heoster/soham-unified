'use client';

/**
 * The console: one screen that runs an agent team and shows everything it does.
 *
 * ── The design intent ──────────────────────────────────────────────────────
 *
 * Three columns, because a run has three things to watch at once: what has
 * happened (the trace), what it is doing now (status, streaming text, approvals),
 * and what it has made (tasks, artifacts, shared memory). Everything that could
 * hide the run — a modal, a settings page, a collapsed drawer — is avoided; a
 * person watching an agent work should never lose sight of it.
 *
 * ── State ──────────────────────────────────────────────────────────────────
 *
 * The run is an async iterator living in a ref; the screen is a fold of its
 * events. That means the console has no polling, no timers pretending to be
 * progress, and no way to show something the run did not do. If the tab is closed
 * mid-run, the checkpoint in localStorage is where it will resume from.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Check,
  ClipboardCopy,
  Download,
  AlertOctagon,
  Play,
  Plus,
  ShieldQuestion,
  Terminal,
  Zap,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import { createAgentRun, describePlan, newSessionId, type AgentRun, type HarnessSnapshot } from '@/lib/agent/harness';
import {
  LIMIT_TIERS,
  buildModelChain,
  clearKeys,
  fallbackChainFor,
  mergeLimits,
  readKeys,
  tierFor,
  writeKeys,
  type KeyMap,
} from '@/lib/agent/models';
import { createModelCaller, listProviderModels } from '@/lib/agent/providers';
import { Blackboard } from '@/lib/agent/memory';
import {
  agentsWithCustom,
  describeRoute,
  routeAgent,
  type AgentProfile,
  type CustomAgent,
} from '@/lib/agent/agents';
import { buildAmbient, describeGeo, fetchGeo } from '@/lib/agent/ambient';
import { buildPlaylist, resolveVideo } from '@/lib/agent/media';
import { fetchPage } from '@/lib/agent/web-client';
import {
  deleteSession,
  exportSession,
  listSessions,
  loadConfig,
  loadCustomAgents,
  renderTraceMarkdown,
  saveConfig,
  saveCustomAgents,
  saveSession,
} from '@/lib/agent/storage';
import type {
  AgentEvent,
  AgentLimits,
  AmbientContext,
  Artifact,
  BudgetSnapshot,
  Checkpoint,
  MemoryNote,
  ModelChain,
  PersistedSession,
  Plan,
  ProviderId,
  ToolName,
} from '@/lib/agent/types';
import { AgentTrace, reduceTimeline, type TimelineEntry } from './agent-trace';
import { ArtifactPanel, BudgetPanel, MemoryPanel, ModelPanel, SessionList, TaskBoard } from './agent-panels';
import { AgentsPanel } from './agents-panel';

type Status = 'idle' | 'running' | 'done';

type Tab = 'tasks' | 'artifacts' | 'memory' | 'agents' | 'budget' | 'models';

const EMPTY_BUDGET: BudgetSnapshot = { steps: 0, tokens: 0, costUsd: 0, elapsedMs: 0, calls: 0 };

/** Rebuild the shared board from a stored trace, so a resumed run keeps context. */
function boardFromSession(session: PersistedSession): Blackboard {
  const board = new Blackboard();
  for (const event of session.events) {
    if (event.type === 'memory.write') {
      board.writeNote({ key: event.note.key, value: event.note.value, tags: event.note.tags, author: event.note.author });
    }
    if (event.type === 'artifact.write') {
      board.writeArtifact({
        name: event.artifact.name,
        kind: event.artifact.kind,
        language: event.artifact.language,
        content: event.artifact.content,
        author: event.artifact.author,
        taskId: event.artifact.taskId,
      });
    }
  }
  return board;
}

export function AgentConsole() {
  /* ── Configuration (device-local) ─────────────────────────────────────── */
  const [keys, setKeys] = useState<KeyMap>({});
  const [overrides, setOverrides] = useState<Record<string, string | undefined>>({});
  const [limits, setLimits] = useState<AgentLimits>(LIMIT_TIERS.hosted);
  const [discovered, setDiscovered] = useState<Partial<Record<ProviderId, string[]>>>({});

  /* ── Agents and ambient context ───────────────────────────────────────── */
  const [customs, setCustoms] = useState<CustomAgent[]>([]);
  /** `null` = let the router choose. */
  const [pinnedAgentId, setPinnedAgentId] = useState<string | null>(null);
  const [autoRoute, setAutoRoute] = useState(true);
  const [ambient, setAmbient] = useState<AmbientContext | null>(null);

  /* ── Run state ────────────────────────────────────────────────────────── */
  const [status, setStatus] = useState<Status>('idle');
  const [entries, setEntries] = useState<TimelineEntry[]>([]);
  const [streaming, setStreaming] = useState<{ text: string; role: string; model: string; step: number } | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [notes, setNotes] = useState<MemoryNote[]>([]);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [budget, setBudget] = useState<BudgetSnapshot>(EMPTY_BUDGET);
  const [approval, setApproval] = useState<Extract<AgentEvent, { type: 'approval.request' }> | null>(null);
  const [ask, setAsk] = useState<string | null>(null);
  const [askDraft, setAskDraft] = useState('');
  const [injectDraft, setInjectDraft] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  /* ── Composer and sessions ────────────────────────────────────────────── */
  const [goal, setGoal] = useState('');
  const [sessions, setSessions] = useState<PersistedSession[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('tasks');
  const [autoScroll, setAutoScroll] = useState(true);

  const runRef = useRef<AgentRun | null>(null);
  const entriesRef = useRef<TimelineEntry[]>([]);
  const eventsRef = useRef<AgentEvent[]>([]);
  const sessionRef = useRef<PersistedSession | null>(null);
  const streamRef = useRef('');
  const goalRef = useRef('');

  /* ── Load device state once ───────────────────────────────────────────── */
  useEffect(() => {
    const stored = readKeys();
    const config = loadConfig();
    const tier = tierFor(stored);
    setKeys(stored);
    setOverrides({ orchestrator: config.orchestrator, worker: config.worker, reviewer: config.reviewer });
    setLimits(mergeLimits(LIMIT_TIERS[tier], config.limits ?? {}));
    setSessions(listSessions());
    setCustoms(loadCustomAgents());
    setPinnedAgentId(config.agentId ?? null);
    setAutoRoute(config.autoRoute !== false);

    // Time and date are free and instant; location needs one round trip, so the
    // console is usable before it lands. The block is rebuilt when it arrives.
    setAmbient(buildAmbient(new Date()));
    void fetchGeo().then(location => {
      if (!location) return;
      setAmbient(current => buildAmbient(new Date(), { timeZone: current?.timeZone, location }));
    });
  }, []);

  const chain: ModelChain = useMemo(() => buildModelChain(keys, overrides), [keys, overrides]);
  const tier = tierFor(keys);
  const agents = useMemo(() => agentsWithCustom(customs), [customs]);
  /**
   * Which agent a goal would use.
   *
   * One function so the chip in the composer, the Agents panel and the run itself
   * can never disagree: a pin wins, then routing if it is on, then the generalist.
   */
  const routeFor = useCallback(
    (text: string) =>
      pinnedAgentId
        ? routeAgent(text, { pinned: pinnedAgentId, customs })
        : autoRoute
          ? routeAgent(text, { customs })
          : routeAgent(text, { pinned: 'general', customs }),
    [pinnedAgentId, autoRoute, customs],
  );

  /** Recomputed on every keystroke — it is string work, not a model call. */
  const routePreview = useMemo(() => routeFor(goal), [goal, routeFor]);
  const activeAgent: AgentProfile = routePreview.agent;

  /* ── Persistence ──────────────────────────────────────────────────────── */
  const persist = useCallback((patch?: Partial<PersistedSession>) => {
    const existing = sessionRef.current;
    if (!existing) return;
    const next: PersistedSession = {
      ...existing,
      ...patch,
      updatedAt: Date.now(),
      events: eventsRef.current,
      budget,
    };
    sessionRef.current = next;
    saveSession(next);
    setSessions(listSessions());
  }, [budget]);

  /* ── Event handling ───────────────────────────────────────────────────── */
  const handleEvent = useCallback(
    (event: AgentEvent) => {
      // Deltas are frequent and never stored; everything else is both.
      if (event.type === 'model.delta') {
        streamRef.current += event.text;
        const text = streamRef.current;
        setStreaming(current => (current ? { ...current, text } : current));
        return;
      }

      eventsRef.current = [...eventsRef.current.slice(-800), event];
      entriesRef.current = reduceTimeline(entriesRef.current, event).slice(-400);
      setEntries(entriesRef.current);

      switch (event.type) {
        case 'model.start':
          streamRef.current = '';
          setStreaming({ text: '', role: event.role, model: event.label, step: event.step });
          break;
        case 'model.end':
          setStreaming(null);
          break;
        case 'plan':
          setPlan(event.plan);
          break;
        case 'memory.write':
          setNotes(current => [...current.filter(note => note.key !== event.note.key), event.note]);
          break;
        case 'artifact.write':
          setArtifacts(current => [...current.filter(item => item.id !== event.artifact.id), event.artifact]);
          break;
        case 'budget':
          setBudget(event.snapshot);
          break;
        case 'approval.request':
          setApproval(event);
          break;
        case 'approval.resolved':
          setApproval(current => (current?.id === event.id ? null : current));
          break;
        case 'ask':
          if (event.question) setAsk(event.question);
          else setAsk(null);
          break;
        case 'checkpoint':
          // A checkpoint carries the board, which is how artifacts written by a
          // tool (a page spill, a playlist) show up even if an event was missed.
          persist();
          break;
        case 'final':
          persist({ finalText: event.text });
          break;
        case 'done':
          setStatus('done');
          setStreaming(null);
          setApproval(null);
          setAsk(null);
          persist({ status: event.reason === 'finished' ? 'done' : event.reason === 'error' ? 'failed' : 'stopped' });
          break;
        default:
          break;
      }
    },
    [persist],
  );

  /* ── Start / resume a run ─────────────────────────────────────────────── */
  const start = useCallback(
    (resume?: PersistedSession, resumeGoal?: string) => {
      const text = (resumeGoal ?? goal).trim();
      if (!text || status === 'running') return;

      const route = routeFor(text);
      const keysNow = readKeys();
      const tierNow = tierFor(keysNow);
      const activeLimits = mergeLimits(LIMIT_TIERS[tierNow], loadConfig().limits ?? {});
      const activeChain = buildModelChain(keysNow, overrides);

      const roleOf = (id: string) =>
        id === activeChain.orchestrator.id ? 'orchestrator' : id === activeChain.reviewer.id ? 'reviewer' : 'worker';

      const callModel = createModelCaller({
        keys: keysNow,
        fallbackFor: model => fallbackChainFor(roleOf(model.id), activeChain, keysNow),
        maxAttempts: tierNow === 'byok' ? 3 : 2,
      });

      const board = resume ? boardFromSession(resume) : new Blackboard();
      const session: PersistedSession = resume ?? {
        id: newSessionId(),
        title: text.slice(0, 64),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        goal: text,
        tier: tierNow,
        status: 'running',
        events: [],
        plan: null,
        checkpoint: null,
        artifactIds: [],
        budget: EMPTY_BUDGET,
      };
      session.status = 'running';
      sessionRef.current = session;
      eventsRef.current = resume?.events ?? [];
      entriesRef.current = resume ? resume.events.reduce(reduceTimeline, [] as TimelineEntry[]) : [];
      streamRef.current = '';
      goalRef.current = text;
      setEntries(entriesRef.current);
      setPlan(resume?.plan ?? null);
      setNotes(board.allNotes());
      setArtifacts(board.allArtifacts());
      setBudget(resume?.budget ?? EMPTY_BUDGET);
      setStatus('running');
      setApproval(null);
      setAsk(null);
      setActiveId(session.id);
      setAutoScroll(true);
      saveSession(session);

      const run = createAgentRun({
        goal: text,
        callModel,
        chain: activeChain,
        limits: activeLimits,
        board,
        checkpoint: resume?.checkpoint ?? null,
        agent: route.agent,
        agentReason: route.reason === 'auto' ? 'auto' : 'pinned',
        agentMatched: route.matched,
        ambient: buildAmbient(new Date(), { location: ambient?.location }),
        // Capabilities are injected, not imported, so a run without one degrades
        // to a refusal the model can read instead of a crash.
        fetchPage,
        resolveVideo: (query, signal) => resolveVideo(query, signal),
        buildPlaylist: (input, signal) => buildPlaylist({ ...input, signal }),
        clock: () => buildAmbient(new Date(), { location: ambient?.location }),
        geo: () => ambient?.location,
        onCheckpoint: (snapshot: HarnessSnapshot) => {
          const current = sessionRef.current;
          if (!current) return;
          sessionRef.current = {
            ...current,
            plan: snapshot.plan,
            checkpoint: snapshot.checkpoint,
            budget: snapshot.budget,
            artifactIds: snapshot.board.artifacts.map((artifact: Artifact) => artifact.id),
            updatedAt: Date.now(),
            events: eventsRef.current,
          };
          saveSession(sessionRef.current);
        },
      });

      runRef.current = run;

      void (async () => {
        try {
          for await (const event of run.events) handleEvent(event);
        } catch (error) {
          setNotice(error instanceof Error ? error.message : String(error));
          setStatus('done');
        }
      })();
    },
    [goal, handleEvent, overrides, status, routeFor, ambient],
  );

  /* ── Controls ─────────────────────────────────────────────────────────── */
  const stop = () => {
    runRef.current?.cancel();
    setStatus('done');
  };

  const approve = (allowed: boolean) => {
    if (approval) runRef.current?.approve(approval.id, allowed);
    setApproval(null);
  };

  const sendAsk = () => {
    runRef.current?.answer(askDraft);
    setAskDraft('');
    setAsk(null);
  };

  const inject = () => {
    if (!injectDraft.trim()) return;
    runRef.current?.inject(injectDraft);
    setInjectDraft('');
    setNotice('Message queued — it is delivered at the next clean step boundary.');
    setTimeout(() => setNotice(null), 4_000);
  };

  const onKeysChange = (next: KeyMap) => {
    setKeys(next);
    writeKeys(next);
    const nextTier = tierFor(next);
    setLimits(current => mergeLimits(LIMIT_TIERS[nextTier], loadConfig().limits ?? {}));
    setNotice(
      nextTier === 'byok'
        ? 'Key saved on this device. Your own models now serve every role, with larger limits.'
        : 'No keys left — runs fall back to the hosted router.',
    );
    setTimeout(() => setNotice(null), 4_000);
  };

  const onOverride = (role: 'orchestrator' | 'worker' | 'reviewer', id: string) => {
    const next = { ...overrides, [role]: id };
    setOverrides(next);
    saveConfig({ ...loadConfig(), orchestrator: next.orchestrator, worker: next.worker, reviewer: next.reviewer });
  };

  const onLimits = (patch: Partial<AgentLimits>) => {
    const next = mergeLimits(limits, patch);
    setLimits(next);
    saveConfig({ ...loadConfig(), limits: next });
  };

  const probe = async () => {
    const results: Partial<Record<ProviderId, string[]>> = {};
    for (const provider of ['google', 'groq', 'openrouter'] as const) {
      const key = keys[provider];
      if (!key) continue;
      try {
        const models = await listProviderModels(provider, key);
        results[provider] = models.map(model => model.id);
      } catch {
        results[provider] = [];
      }
    }
    setDiscovered(results);
    const total = Object.values(results).reduce((sum, list) => sum + (list?.length ?? 0), 0);
    setNotice(total > 0 ? `${total} models reachable with these keys.` : 'None of these keys could list models.');
    setTimeout(() => setNotice(null), 5_000);
  };

  const copyTrace = async () => {
    if (!sessionRef.current) return;
    try {
      await navigator.clipboard.writeText(renderTraceMarkdown(sessionRef.current));
      setNotice('Trace copied as Markdown.');
    } catch {
      setNotice('Clipboard is blocked in this browser.');
    }
    setTimeout(() => setNotice(null), 3_000);
  };

  const downloadTrace = () => {
    if (!sessionRef.current) return;
    const blob = new Blob([exportSession(sessionRef.current)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${sessionRef.current.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'session'}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const openSession = (id: string) => {
    const session = sessions.find(item => item.id === id);
    if (!session) return;
    setActiveId(id);
    sessionRef.current = session;
    eventsRef.current = session.events;
    entriesRef.current = session.events.reduce(reduceTimeline, [] as TimelineEntry[]);
    setEntries(entriesRef.current);
    setPlan(session.plan);
    setBudget(session.budget);
    const board = boardFromSession(session);
    setNotes(board.allNotes());
    setArtifacts(board.allArtifacts());
    setStatus(session.status === 'running' ? 'done' : 'idle');
    setGoal(session.goal);
  };

  const removeSession = (id: string) => {
    deleteSession(id);
    setSessions(listSessions());
    if (activeId === id) {
      setActiveId(null);
      sessionRef.current = null;
      entriesRef.current = [];
      setEntries([]);
      setPlan(null);
      setBudget(EMPTY_BUDGET);
      setNotes([]);
      setArtifacts([]);
    }
  };

  const reset = () => {
    runRef.current?.cancel();
    runRef.current = null;
    sessionRef.current = null;
    eventsRef.current = [];
    entriesRef.current = [];
    setEntries([]);
    setPlan(null);
    setNotes([]);
    setArtifacts([]);
    setBudget(EMPTY_BUDGET);
    setStatus('idle');
    setActiveId(null);
    setGoal('');
    setApproval(null);
    setAsk(null);
  };

  /* ── Agent management ─────────────────────────────────────────────────── */

  const selectAgent = (id: string | null) => {
    setPinnedAgentId(id);
    saveConfig({ ...loadConfig(), agentId: id });
  };

  const setRouting = (enabled: boolean) => {
    setAutoRoute(enabled);
    saveConfig({ ...loadConfig(), autoRoute: enabled });
  };

  const createCustom = (draft: Omit<CustomAgent, 'id' | 'createdAt'>) => {
    const slug = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'agent';
    const agent: CustomAgent = { ...draft, id: `custom:${slug}`, createdAt: Date.now() };
    const next = [...customs.filter(item => item.id !== agent.id), agent];
    setCustoms(next);
    saveCustomAgents(next);
    setNotice(`${agent.name} is on the shelf. Its trigger phrases will call it.`);
    setTimeout(() => setNotice(null), 4_000);
  };

  const deleteCustom = (id: string) => {
    const next = customs.filter(item => item.id !== id);
    setCustoms(next);
    saveCustomAgents(next);
    if (pinnedAgentId === id) selectAgent(null);
  };

  const running = status === 'running';
  const checkpoint: Checkpoint | null = sessionRef.current?.checkpoint ?? null;

  /* ── Render ───────────────────────────────────────────────────────────── */
  return (
    <div className="relative min-h-screen bg-[#07090d] text-white">
      {/* A quiet grid, so the console reads as an instrument panel. */}
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 opacity-[0.35]"
        style={{
          backgroundImage:
            'radial-gradient(circle at 20% 0%, rgba(168,228,0,0.06), transparent 45%), radial-gradient(circle at 85% 10%, rgba(117,198,221,0.05), transparent 40%), linear-gradient(rgba(255,255,255,0.02) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.02) 1px, transparent 1px)',
          backgroundSize: 'auto, auto, 44px 44px, 44px 44px',
        }}
      />

      <div className="relative mx-auto flex min-h-screen w-full max-w-[1600px] flex-col">
        {/* ── Header ─────────────────────────────────────────────────────── */}
        <header className="flex flex-wrap items-center gap-3 border-b border-white/8 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="grid size-7 place-items-center rounded-md bg-lime-400/10 ring-1 ring-lime-400/25">
              <Terminal className="size-4 text-lime-300" />
            </span>
            <div className="leading-tight">
              <div className="text-[12.5px] font-semibold tracking-wide text-white/90">Agent console</div>
              <div className="font-mono text-[9.5px] uppercase tracking-[0.18em] text-white/25">
                harness · {tier === 'byok' ? 'own models' : 'hosted'}
              </div>
            </div>
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <StatusPill status={status} label={streaming ? `${streaming.role} · step ${streaming.step + 1}` : undefined} />
            <Chip icon={<Zap className="size-3" />} label={`${budget.steps}/${limits.maxTotalSteps}`} />
            <Chip label={`${(budget.tokens / 1_000).toFixed(1)}k tok`} />
            {budget.costUsd > 0 ? <Chip label={`$${budget.costUsd.toFixed(4)}`} /> : null}
            <button
              type="button"
              onClick={() => setAutoScroll(value => !value)}
              className={cn(
                'rounded-md px-2 py-1 text-[10.5px] transition-colors',
                autoScroll ? 'bg-white/8 text-white/70' : 'text-white/35 hover:text-white/60',
              )}
              title="Follow the trace"
            >
              follow
            </button>
            <IconButton onClick={copyTrace} title="Copy trace as Markdown">
              <ClipboardCopy className="size-3.5" />
            </IconButton>
            <IconButton onClick={downloadTrace} title="Export session JSON">
              <Download className="size-3.5" />
            </IconButton>
            <IconButton onClick={reset} title="New run">
              <Plus className="size-3.5" />
            </IconButton>
          </div>
        </header>

        {notice ? (
          <div className="border-b border-lime-400/15 bg-lime-400/[0.06] px-4 py-1.5 text-[11px] text-lime-100/80">
            {notice}
          </div>
        ) : null}

        {/* ── Body ───────────────────────────────────────────────────────── */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-0 lg:grid-cols-[240px_minmax(0,1fr)_330px]">
          {/* Left rail */}
          <aside className="hidden min-h-0 flex-col gap-4 overflow-y-auto border-r border-white/8 p-3 lg:flex">
            <section>
              <RailTitle>Runs</RailTitle>
              <SessionList
                sessions={sessions}
                activeId={activeId}
                onSelect={openSession}
                onDelete={removeSession}
                onNew={reset}
              />
            </section>

            <section>
              <RailTitle>Agent</RailTitle>
              <button
                type="button"
                onClick={() => setTab('agents')}
                className="w-full rounded-md bg-white/[0.03] px-2 py-1.5 text-left transition-colors hover:bg-white/[0.06]"
              >
                <span className="flex items-center gap-1.5">
                  <span className="grid size-5 shrink-0 place-items-center rounded bg-lime-400/15 font-mono text-[9px] text-lime-200">
                    {activeAgent.glyph}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[10.5px] text-white/70">{activeAgent.name}</span>
                </span>
                <span className="mt-0.5 block truncate text-[9px] text-white/25">
                  {pinnedAgentId ? 'pinned' : autoRoute ? describeRoute(routePreview) : 'routing off'}
                </span>
              </button>
            </section>

            <section>
              <RailTitle>Now</RailTitle>
              <div className="space-y-1 text-[10px] text-white/35">
                <Row label="date" value={ambient ? `${ambient.weekday.slice(0, 3)} ${ambient.dateLong}` : '—'} />
                <Row label="time" value={ambient ? ambient.timeShort : '—'} />
                <Row label="zone" value={ambient ? ambient.timeZone : '—'} />
                <Row label="around" value={describeGeo(ambient?.location) || 'unknown'} />
              </div>
            </section>

            <section>
              <RailTitle>Team</RailTitle>
              <div className="space-y-1">
                {(['orchestrator', 'worker', 'reviewer'] as const).map(role => (
                  <div key={role} className="flex items-center justify-between rounded-md bg-white/[0.02] px-2 py-1.5">
                    <span className="text-[10px] text-white/35">{role}</span>
                    <span className="max-w-[120px] truncate font-mono text-[9.5px] text-white/55">{chain[role].id}</span>
                  </div>
                ))}
              </div>
            </section>

            <section>
              <RailTitle>Session</RailTitle>
              <div className="space-y-1 text-[10px] text-white/35">
                <Row label="plan" value={describePlan(plan)} />
                <Row label="checkpoint" value={checkpoint ? checkpoint.state : 'none yet'} />
                <Row label="artifacts" value={String(artifacts.length)} />
                <Row label="notes" value={String(notes.length)} />
                <Row label="parallel" value={String(limits.maxParallel)} />
              </div>
            </section>

            <p className="mt-auto text-[9.5px] leading-relaxed text-white/20">
              Everything on this screen stays in this browser. Sessions, keys and artifacts are stored on the device.
            </p>
          </aside>

          {/* Center */}
          <main className="flex min-h-0 flex-col">
            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-5">
              {entries.length === 0 && !streaming ? (
                <EmptyState onPick={setGoal} />
              ) : (
                <AgentTrace entries={entries.slice(-400)} streaming={streaming} autoScroll={autoScroll} />
              )}

              {approval ? (
                <ApprovalCard
                  tool={approval.tool}
                  reason={approval.reason}
                  input={approval.input}
                  onDecide={approve}
                />
              ) : null}

              {ask ? (
                <div className="mt-2 rounded-xl border border-sky-400/25 bg-sky-400/[0.06] p-3">
                  <div className="mb-2 flex items-center gap-1.5">
                    <ShieldQuestion className="size-3.5 text-sky-300" />
                    <span className="text-[11px] uppercase tracking-[0.12em] text-sky-200/80">Agent needs input</span>
                  </div>
                  <p className="mb-2 text-[12px] text-white/75">{ask}</p>
                  <div className="flex gap-2">
                    <input
                      value={askDraft}
                      onChange={event => setAskDraft(event.target.value)}
                      onKeyDown={event => {
                        if (event.key === 'Enter') sendAsk();
                      }}
                      placeholder="Your answer…"
                      className="flex-1 rounded-md border border-white/10 bg-black/40 px-2 py-1.5 text-[12px] text-white/85 outline-none focus:border-sky-400/40"
                    />
                    <button
                      type="button"
                      onClick={sendAsk}
                      className="rounded-md bg-sky-400/15 px-3 py-1.5 text-[11px] text-sky-200 ring-1 ring-sky-400/30 hover:bg-sky-400/25"
                    >
                      Send
                    </button>
                  </div>
                </div>
              ) : null}
            </div>

            {/* Composer */}
            <div className="border-t border-white/8 bg-[#080b11]/80 p-3 backdrop-blur sm:p-4">
              {/* Which agent will run. A select rather than a menu: it is one
                  control, it is keyboard-navigable, and it shows every agent at
                  once, which is what "manage the agents" actually needs here. */}
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <span className="grid size-5 shrink-0 place-items-center rounded bg-white/8 font-mono text-[9px] text-white/60">
                  {activeAgent.glyph}
                </span>
                <select
                  value={pinnedAgentId ?? ''}
                  onChange={event => selectAgent(event.target.value || null)}
                  className="max-w-[190px] rounded-md border border-white/10 bg-black/40 px-1.5 py-1 text-[10.5px] text-white/75 outline-none focus:border-lime-400/40"
                  title="Pin an agent, or let the request decide"
                >
                  <option value="">Auto — match the request</option>
                  {agents.map(agent => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
                <span className="min-w-0 flex-1 truncate text-[9.5px] text-white/25">
                  {pinnedAgentId
                    ? activeAgent.tagline
                    : autoRoute
                      ? goal.trim()
                        ? `${routePreview.agent.name}${routePreview.matched.length ? ` · ${routePreview.matched.slice(0, 3).join(', ')}` : ''}`
                        : 'the request picks the specialist'
                      : 'routing off — the generalist runs'}
                </span>
                <button
                  type="button"
                  onClick={() => setTab('agents')}
                  className="shrink-0 rounded px-1.5 py-0.5 text-[9.5px] text-white/30 transition-colors hover:bg-white/8 hover:text-white/70"
                >
                  manage
                </button>
              </div>

              {running ? (
                <div className="mb-2 flex gap-2">
                  <input
                    value={injectDraft}
                    onChange={event => setInjectDraft(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter') inject();
                    }}
                    placeholder="Steer the run — delivered between steps…"
                    className="flex-1 rounded-md border border-white/10 bg-black/40 px-2.5 py-1.5 text-[11.5px] text-white/80 outline-none placeholder:text-white/25 focus:border-lime-400/40"
                  />
                  <button
                    type="button"
                    onClick={inject}
                    className="rounded-md border border-white/10 px-3 py-1.5 text-[11px] text-white/60 hover:border-lime-400/30 hover:text-white/90"
                  >
                    Inject
                  </button>
                </div>
              ) : null}

              <div className="flex items-end gap-2">
                <textarea
                  value={goal}
                  onChange={event => setGoal(event.target.value)}
                  onKeyDown={event => {
                    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') start();
                  }}
                  rows={2}
                  placeholder="Give the team a goal. Research, build, compare, explain — it plans the steps itself."
                  className="min-h-[52px] flex-1 resize-y rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-[12.5px] leading-relaxed text-white/85 outline-none transition-colors placeholder:text-white/25 focus:border-lime-400/40"
                />
                {running ? (
                  <button
                    type="button"
                    onClick={stop}
                    className="flex items-center gap-1.5 rounded-lg bg-rose-500/15 px-3.5 py-2.5 text-[12px] font-medium text-rose-200 ring-1 ring-rose-400/30 transition-colors hover:bg-rose-500/25"
                  >
                    <Ban className="size-3.5" /> Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => start()}
                    disabled={!goal.trim()}
                    className="flex items-center gap-1.5 rounded-lg bg-lime-400/15 px-3.5 py-2.5 text-[12px] font-medium text-lime-200 ring-1 ring-lime-400/30 transition-colors hover:bg-lime-400/25 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Play className="size-3.5" /> Run
                  </button>
                )}
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[9.5px] text-white/25">
                <span>⌘/Ctrl + ↵ to run</span>
                <span className="text-white/15">·</span>
                <span>{limits.maxTasks} tasks · {limits.maxStepsPerTask} steps each · {limits.maxParallel} in parallel</span>
                {checkpoint && checkpoint.state !== 'complete' && status !== 'running' ? (
                  <button
                    type="button"
                    onClick={() => sessionRef.current && start(sessionRef.current, sessionRef.current.goal)}
                    className="ml-auto rounded border border-white/10 px-2 py-0.5 text-[9.5px] text-white/50 hover:border-lime-400/30 hover:text-white/85"
                  >
                    Resume from checkpoint
                  </button>
                ) : null}
              </div>
            </div>
          </main>

          {/* Right panel */}
          <aside className="min-h-0 border-t border-white/8 lg:border-l lg:border-t-0">
            <div className="flex gap-1 border-b border-white/8 p-2">
              {(
                [
                  ['tasks', 'Tasks'],
                  ['artifacts', 'Files'],
                  ['memory', 'Memory'],
                  ['agents', 'Agents'],
                  ['budget', 'Budget'],
                  ['models', 'Models'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={cn(
                    'rounded-md px-2 py-1 text-[10.5px] transition-colors',
                    tab === id ? 'bg-white/10 text-white/85' : 'text-white/35 hover:text-white/60',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="max-h-[calc(100vh-8.5rem)] overflow-y-auto p-3">
              {tab === 'tasks' ? <TaskBoard plan={plan} /> : null}
              {tab === 'artifacts' ? <ArtifactPanel artifacts={artifacts} /> : null}
              {tab === 'memory' ? <MemoryPanel notes={notes} /> : null}
              {tab === 'agents' ? (
                <AgentsPanel
                  agents={agents}
                  selectedId={pinnedAgentId}
                  autoRoute={autoRoute}
                  onSelect={selectAgent}
                  onAutoRoute={setRouting}
                  preview={goal.trim() ? routePreview : null}
                  customs={customs}
                  onCreate={createCustom}
                  onDelete={deleteCustom}
                />
              ) : null}
              {tab === 'budget' ? <BudgetPanel budget={budget} limits={limits} /> : null}
              {tab === 'models' ? (
                <ModelPanel
                  keys={keys}
                  onKeys={onKeysChange}
                  chain={chain}
                  overrides={overrides}
                  onOverride={onOverride}
                  limits={limits}
                  onLimits={onLimits}
                  tier={tier}
                  onProbe={probe}
                  discovered={discovered}
                />
              ) : null}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}

/* ─── Small pieces ────────────────────────────────────────────────────────── */

function RailTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-1.5 text-[9.5px] font-medium uppercase tracking-[0.16em] text-white/25">{children}</h2>;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span>{label}</span>
      <span className="max-w-[130px] truncate font-mono text-white/55">{value}</span>
    </div>
  );
}

function Chip({ icon, label }: { icon?: React.ReactNode; label: string }) {
  return (
    <span className="flex items-center gap-1 rounded-md bg-white/5 px-2 py-1 font-mono text-[10px] text-white/45">
      {icon}
      {label}
    </span>
  );
}

function IconButton({ onClick, title, children }: { onClick: () => void; title: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="rounded-md p-1.5 text-white/35 transition-colors hover:bg-white/8 hover:text-white/80"
    >
      {children}
    </button>
  );
}

function StatusPill({ status, label }: { status: Status; label?: string }) {
  const tone =
    status === 'running'
      ? 'bg-lime-400/10 text-lime-200 ring-lime-400/30'
      : status === 'done'
        ? 'bg-white/5 text-white/50 ring-white/10'
        : 'bg-white/5 text-white/35 ring-white/10';

  return (
    <span className={cn('flex items-center gap-1.5 rounded-md px-2 py-1 text-[10px] ring-1', tone)}>
      <span
        className={cn('size-1.5 rounded-full', status === 'running' ? 'animate-pulse bg-lime-300' : 'bg-white/30')}
      />
      {label ?? (status === 'running' ? 'running' : status === 'done' ? 'finished' : 'idle')}
    </span>
  );
}

function ApprovalCard({
  tool,
  reason,
  input,
  onDecide,
}: {
  tool: ToolName;
  reason: string;
  input: unknown;
  onDecide: (allowed: boolean) => void;
}) {
  const code =
    input && typeof input === 'object' && 'code' in (input as Record<string, unknown>)
      ? String((input as Record<string, unknown>).code)
      : JSON.stringify(input, null, 2);

  return (
    <div className="mt-2 rounded-xl border border-amber-400/30 bg-amber-400/[0.06] p-3">
      <div className="mb-1.5 flex items-center gap-1.5">
        <AlertOctagon className="size-3.5 text-amber-300" />
        <span className="text-[11px] uppercase tracking-[0.12em] text-amber-200/85">Approval needed · {tool}</span>
      </div>
      <p className="mb-2 text-[11.5px] leading-relaxed text-white/60">{reason}</p>
      <pre className="mb-2 max-h-52 overflow-auto rounded bg-black/40 p-2 font-mono text-[10.5px] leading-relaxed text-white/70">
        {code}
      </pre>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => onDecide(true)}
          className="flex items-center gap-1.5 rounded-md bg-amber-400/15 px-3 py-1.5 text-[11px] text-amber-100 ring-1 ring-amber-400/30 hover:bg-amber-400/25"
        >
          <Check className="size-3" /> Run it
        </button>
        <button
          type="button"
          onClick={() => onDecide(false)}
          className="flex items-center gap-1.5 rounded-md border border-white/10 px-3 py-1.5 text-[11px] text-white/55 hover:text-white/85"
        >
          <Ban className="size-3" /> Deny
        </button>
      </div>
    </div>
  );
}

function EmptyState({ onPick }: { onPick: (goal: string) => void }) {
  const examples = [
    'Compare three vector databases for a 50M-vector workload, with pricing and sources.',
    'Write a TypeScript function that validates an Indian PIN code, with tests, and prove it runs.',
    'Research what changed in the Gemini API this year and summarise the breaking changes.',
  ];

  return (
    <div className="mx-auto max-w-xl py-10">
      <div className="mb-4 text-center">
        <div className="mx-auto mb-3 grid size-11 place-items-center rounded-xl bg-white/[0.03] ring-1 ring-white/10">
          <Terminal className="size-5 text-lime-300/80" />
        </div>
        <h1 className="text-[15px] font-medium text-white/85">Give the team a goal</h1>
        <p className="mx-auto mt-1 max-w-sm text-[11.5px] leading-relaxed text-white/35">
          A lead model plans the work, small models execute it in parallel, and everything they decide is shared on a
          board you can read.
        </p>
      </div>

      <div className="space-y-1.5">
        {examples.map(example => (
          <button
            key={example}
            type="button"
            onClick={() => onPick(example)}
            className="w-full rounded-lg border border-white/8 bg-white/[0.02] px-3 py-2 text-left text-[11.5px] text-white/55 transition-colors hover:border-lime-400/25 hover:text-white/85"
          >
            {example}
          </button>
        ))}
      </div>

      <p className="mt-4 text-center text-[10px] text-white/20">
        Needs a model key in <span className="text-white/35">Models</span>, or the hosted router will answer with
        smaller limits.
      </p>
    </div>
  );
}
