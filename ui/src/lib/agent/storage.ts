/**
 * Durable state, on the device.
 *
 * ── Why localStorage and not a table ───────────────────────────────────────
 *
 * A harness session is a working artifact: a trace, some notes, a few files, and
 * an idea of where it got to. None of that belongs in SOHAM's shared database —
 * it is one person's scratch work, it may contain code they have not published,
 * and it is only useful to them. Keeping it on their device means closing the tab
 * does not erase a long run, and it also means there is nothing to leak.
 *
 * ── The hard part is not writing, it is not breaking the page ──────────────
 *
 * localStorage throws on quota (`QuotaExceededError`), throws in some privacy
 * modes, and is shared with every other thing this origin stores. An agent trace
 * is unbounded by nature, so three rules:
 *
 *   1. **Cap what is stored.** A session keeps the newest events, not all of
 *      them; artifacts are capped by count and size.
 *   2. **Never let a storage failure fail the run.** Every write is wrapped; a
 *      full disk degrades to an in-memory session, not a crashed tab.
 *   3. **Prune oldest-first on pressure.** When the quota rejects a write, drop
 *      the oldest finished sessions and try once more before giving up.
 */

import type { AgentEvent, AgentLimits, PersistedSession, ToolName } from './types';
import type { CustomAgent } from './agents';

const STORE_KEY = 'soham.agent.sessions.v1';
const CONFIG_KEY = 'soham.agent.config.v1';
/** Custom agent profiles, kept out of the session store on purpose. */
export const CUSTOM_AGENTS_KEY = 'soham.agent.agents.v1';
const VERSION = 1;

/** Sessions kept. Old ones are pruned without asking; they are scratch work. */
export const MAX_SESSIONS = 20;
/** Trace events kept per session. Older ones are dropped from the front. */
export const MAX_EVENTS = 500;
/** Artifacts embedded in a session: enough for a real deliverable set. */
export const MAX_ARTIFACTS = 40;
/** Characters of artifact content kept per session. */
export const MAX_ARTIFACT_CHARS = 400_000;

export interface Store {
  version: number;
  sessions: PersistedSession[];
  activeId: string | null;
}

function emptyStore(): Store {
  return { version: VERSION, sessions: [], activeId: null };
}

/** Keep the newest events, and never store a delta: deltas are for the screen. */
export function trimEvents(events: AgentEvent[], limit = MAX_EVENTS): AgentEvent[] {
  const keep = events.filter(event => event.type !== 'model.delta');
  return keep.length > limit ? keep.slice(keep.length - limit) : keep;
}

function trimSession(session: PersistedSession): PersistedSession {
  return {
    ...session,
    events: trimEvents(session.events),
    artifactIds: session.artifactIds.slice(0, MAX_ARTIFACTS * 2),
  };
}

export function loadStore(): Store {
  if (typeof localStorage === 'undefined') return emptyStore();
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return emptyStore();
    const parsed = JSON.parse(raw) as Partial<Store>;
    if (!parsed || parsed.version !== VERSION || !Array.isArray(parsed.sessions)) return emptyStore();
    return {
      version: VERSION,
      sessions: parsed.sessions.filter(session => session && typeof session.id === 'string').map(trimSession),
      activeId: typeof parsed.activeId === 'string' ? parsed.activeId : null,
    };
  } catch {
    // Corrupt or from an older shape. Starting clean is better than throwing on
    // every read for the rest of the session.
    return emptyStore();
  }
}

function writeStore(store: Store): { ok: boolean; pruned: number } {
  if (typeof localStorage === 'undefined') return { ok: false, pruned: 0 };

  const attempt = (value: Store): boolean => {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  };

  if (attempt(store)) return { ok: true, pruned: 0 };

  // Quota pressure: drop the oldest *finished* sessions first. A running session
  // is the one the person is looking at, so it goes last.
  const ordered = [...store.sessions].sort((a, b) => {
    const running = Number(a.status === 'running') - Number(b.status === 'running');
    return running !== 0 ? running : a.updatedAt - b.updatedAt;
  });

  let pruned = 0;
  while (ordered.length > 0) {
    ordered.shift();
    pruned += 1;
    const candidate: Store = { ...store, sessions: ordered };
    if (attempt(candidate)) return { ok: true, pruned };
  }

  // Even an empty store failed: storage is blocked entirely. The caller keeps
  // the session in memory and the UI says so.
  return { ok: false, pruned };
}

export function listSessions(): PersistedSession[] {
  return loadStore().sessions.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getSession(id: string): PersistedSession | undefined {
  return loadStore().sessions.find(session => session.id === id);
}

export function setActiveSession(id: string | null): void {
  const store = loadStore();
  writeStore({ ...store, activeId: id });
}

/** Upsert, newest first, capped. Returns whether the write survived. */
export function saveSession(session: PersistedSession): boolean {
  const store = loadStore();
  const trimmed = trimSession(session);
  const others = store.sessions.filter(existing => existing.id !== trimmed.id);
  const sessions = [trimmed, ...others]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SESSIONS);

  const result = writeStore({ version: VERSION, sessions, activeId: trimmed.id });
  return result.ok;
}

export function deleteSession(id: string): void {
  const store = loadStore();
  writeStore({
    version: VERSION,
    sessions: store.sessions.filter(session => session.id !== id),
    activeId: store.activeId === id ? null : store.activeId,
  });
}

export function clearAllSessions(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(STORE_KEY);
  } catch {
    /* nothing to do */
  }
}

/* ─── Portability ─────────────────────────────────────────────────────────── */

/**
 * Export one session as JSON.
 *
 * A transcript of an agent run is evidence. Being able to take it out — into a
 * bug report, a review, or another machine — is the difference between a demo and
 * a tool, and it costs one `JSON.stringify`.
 */
export function exportSession(session: PersistedSession): string {
  return JSON.stringify({ kind: 'soham-agent-session', version: VERSION, session: trimSession(session) }, null, 2);
}

export function importSession(json: string): PersistedSession | null {
  try {
    const parsed = JSON.parse(json) as { kind?: string; session?: PersistedSession };
    const session = parsed?.session;
    if (!session || typeof session.id !== 'string' || !Array.isArray(session.events)) return null;
    // Imported state is untrusted: it may be hand-edited or from a future shape.
    // Normalise the fields the UI dereferences unconditionally.
    return trimSession({
      ...session,
      title: String(session.title ?? 'Imported session').slice(0, 120),
      goal: String(session.goal ?? '').slice(0, 2_000),
      status: session.status === 'running' ? 'stopped' : session.status,
      events: session.events,
      artifactIds: Array.isArray(session.artifactIds) ? session.artifactIds : [],
      budget: session.budget ?? { steps: 0, tokens: 0, costUsd: 0, elapsedMs: 0, calls: 0 },
    });
  } catch {
    return null;
  }
}

/* ─── Config ──────────────────────────────────────────────────────────────── */

export interface AgentConfig {
  orchestrator?: string;
  worker?: string;
  reviewer?: string;
  /** Overrides applied on top of the tier's defaults. */
  limits?: Partial<AgentLimits>;
  /** Pause between steps — useful when watching a run rather than reading it. */
  stepMode?: boolean;
  /** The agent to pin, or `null`/absent to route automatically. */
  agentId?: string | null;
  /** Whether the router chooses, defaulting to on. */
  autoRoute?: boolean;
}

/* ─── Custom agents ───────────────────────────────────────────────────────── */

/**
 * A person's own profiles, kept apart from the session store.
 *
 * They are configuration, not history: a custom agent should survive clearing
 * sessions, and losing a run should never lose the agent that ran it. The cap is
 * deliberately small — this is a shelf of specialists, not a directory.
 */
export const MAX_CUSTOM_AGENTS = 24;

/** Validation lives with persistence so a corrupt entry can never reach routing. */
export function sanitizeCustomAgents(value: unknown): CustomAgent[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const agents: CustomAgent[] = [];

  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const raw = entry as Record<string, unknown>;
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 60) : '';
    if (!name) continue;
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : `custom:${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const triggers = Array.isArray(raw.triggers)
      ? raw.triggers.filter((trigger): trigger is string => typeof trigger === 'string').map(trigger => trigger.trim().toLowerCase()).filter(Boolean).slice(0, 40)
      : [];
    const tools = Array.isArray(raw.tools)
      ? raw.tools.filter((tool): tool is ToolName => typeof tool === 'string').slice(0, 20)
      : undefined;

    agents.push({
      id: id.startsWith('custom:') ? id : `custom:${id}`,
      name,
      tagline: typeof raw.tagline === 'string' ? raw.tagline.trim().slice(0, 140) : '',
      voice: typeof raw.voice === 'string' ? raw.voice.slice(0, 2_000) : '',
      triggers,
      glyph: typeof raw.glyph === 'string' ? raw.glyph.slice(0, 2) : undefined,
      tools,
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    });
  }

  return agents.slice(0, MAX_CUSTOM_AGENTS);
}

export function loadCustomAgents(): CustomAgent[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CUSTOM_AGENTS_KEY);
    return raw ? sanitizeCustomAgents(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function saveCustomAgents(agents: CustomAgent[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(CUSTOM_AGENTS_KEY, JSON.stringify(sanitizeCustomAgents(agents)));
  } catch {
    /* the in-memory list still works for this session */
  }
}

export function loadConfig(): AgentConfig {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as AgentConfig;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveConfig(config: AgentConfig): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  } catch {
    /* the run continues with the in-memory config */
  }
}

/* ─── Trace rendering helpers ─────────────────────────────────────────────── */

/**
 * A Markdown rendering of a session trace.
 *
 * Used for the "copy trace" action: a person pasting this into an issue gets the
 * plan, every tool call with its result, the warnings, and the budget — in the
 * order it happened.
 */
export function renderTraceMarkdown(session: PersistedSession): string {
  const lines: string[] = [
    `# ${session.title}`,
    '',
    `- Goal: ${session.goal}`,
    `- Status: ${session.status}`,
    `- Steps: ${session.budget.steps} · Tokens: ${session.budget.tokens.toLocaleString()} · Cost: $${session.budget.costUsd.toFixed(4)}`,
    '',
  ];

  for (const event of session.events) {
    switch (event.type) {
      case 'plan':
        lines.push(`## Plan — ${event.plan.goal}`, '');
        for (const task of event.plan.tasks) {
          lines.push(`- **${task.title}** (${task.role}${task.group ? `, group ${task.group}` : ''}): ${task.brief}`);
        }
        lines.push('');
        break;
      case 'task.start':
        lines.push(`### Task: ${event.title} (${event.role})`, '');
        break;
      case 'task.end':
        lines.push(`> ${event.status === 'done' ? 'Done' : 'Failed'}: ${event.summary}`, '');
        break;
      case 'tool.start':
        lines.push('```json', `${event.tool} ${JSON.stringify(event.input).slice(0, 1_500)}`, '```');
        break;
      case 'tool.end':
        lines.push(`<sub>${event.tool} → ${event.ok ? 'ok' : 'failed'} in ${event.elapsedMs}ms</sub>`, '', '```', event.content.slice(0, 3_000), '```', '');
        break;
      case 'think':
        lines.push(`*${event.text.slice(0, 800)}*`, '');
        break;
      case 'artifact.write':
        lines.push(`**Artifact:** ${event.artifact.name} (${event.artifact.kind}, v${event.artifact.version})`, '');
        break;
      case 'warning':
        lines.push(`> ⚠️ ${event.message}`, '');
        break;
      case 'error':
        lines.push(`> ❌ ${event.message}`, '');
        break;
      case 'final':
        lines.push('## Answer', '', event.text, '');
        break;
      case 'done':
        lines.push(`*Ended: ${event.reason}*`, '');
        break;
      default:
        break;
    }
  }

  return lines.join('\n');
}
