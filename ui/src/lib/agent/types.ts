/**
 * Types for the agent harness.
 *
 * ── The shape of the thing ─────────────────────────────────────────────────
 *
 * A harness is not a chatbot with tools bolted on. It is a runtime: it owns the
 * model calls, the tool registry, the budgets, the approvals, the trace, and the
 * durable state. The model proposes; the harness decides what is allowed, runs
 * it, records it, and decides when to stop.
 *
 * That distinction is why so much of this file is bookkeeping rather than
 * prompt text. The prompt is the least reliable part of the system, so every
 * invariant that can be enforced in code is enforced in code:
 *
 *   • a step budget that cannot be exceeded, whatever the model asks for;
 *   • a tool allow-list per role, checked before execution;
 *   • a loop detector, because a stuck model will happily repeat itself;
 *   • a trace of typed events, because "what happened" must not depend on
 *     parsing prose afterwards;
 *   • a checkpoint, because a long session must survive a closed tab.
 */

/* ─── Providers and models ────────────────────────────────────────────────── */

export type ProviderId = 'groq' | 'google' | 'openrouter' | 'soham';

/** How a model is used by the harness. Cheap workers, expensive decision-makers. */
export type ModelTier = 'large' | 'medium' | 'small';

export interface ModelSpec {
  /** Provider-native model id, e.g. `openai/gpt-oss-120b`. */
  id: string;
  provider: ProviderId;
  label: string;
  tier: ModelTier;
  /** Context window in tokens, as the provider reports it. */
  contextWindow: number;
  /** USD per million input tokens. 0 for hosted/free models. */
  costInPerM: number;
  /** USD per million output tokens. */
  costOutPerM: number;
  /** Whether the model is known to follow a JSON/protocol prompt reliably. */
  structured: boolean;
}

/** The three roles the harness needs a model for. */
export interface ModelChain {
  /** Plans, delegates, reviews and writes the final answer. */
  orchestrator: ModelSpec;
  /** Runs the work inside a task. Small and fast by default. */
  worker: ModelSpec;
  /** Optional second opinion on a finished task. */
  reviewer: ModelSpec;
}

/* ─── Conversation primitives ─────────────────────────────────────────────── */

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  /** USD, computed from the model's published prices. */
  costUsd: number;
}

export interface ModelCallInput {
  system: string;
  messages: ChatMessage[];
  model: ModelSpec;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /**
   * Called with each token as it arrives, when the transport supports it.
   *
   * This is what makes the trace live rather than a spinner: the person sees the
   * agent thinking in the same second it is thinking, which is the difference
   * between "it is working" and "it is hung".
   */
  onDelta?: (text: string) => void;
}

export interface ModelCallOutput {
  text: string;
  /** The model that actually answered — may differ from the requested one. */
  model: string;
  provider: ProviderId;
  usage: Usage;
  elapsedMs: number;
}

/** Injected so the harness can be tested without a network. */
export type ModelCaller = (input: ModelCallInput) => Promise<ModelCallOutput>;

/* ─── Roles and tools ─────────────────────────────────────────────────────── */

export type AgentRole =
  | 'orchestrator'
  | 'researcher'
  | 'coder'
  | 'analyst'
  | 'writer'
  | 'reviewer'
  | 'critic';

export type ToolName =
  | 'web_search'
  | 'web_read'
  | 'youtube'
  | 'time_now'
  | 'location'
  | 'memory_write'
  | 'memory_read'
  | 'artifact_write'
  | 'artifact_read'
  | 'run_js'
  | 'read_skill'
  | 'ask_user'
  | 'final';

export interface ToolResult {
  ok: boolean;
  /** What the model sees. Always text — never a live object. */
  content: string;
  /** True when the tool output was spilled to an artifact instead of inlined. */
  spilledTo?: string;
  elapsedMs: number;
}

/* ─── Plan and tasks ──────────────────────────────────────────────────────── */

export interface PlannedTask {
  id: string;
  title: string;
  role: AgentRole;
  /** What this worker must produce, in one or two sentences. */
  brief: string;
  /** Tasks with the same group run together. Read-only work may be parallel. */
  group: number;
  /** Set by the harness when the plan is validated. */
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
}

export interface Plan {
  goal: string;
  /** The harness's own reading of what "done" looks like. */
  definitionOfDone: string;
  tasks: PlannedTask[];
}

/* ─── Durable state ───────────────────────────────────────────────────────── */

export interface MemoryNote {
  id: string;
  key: string;
  value: string;
  tags: string[];
  author: AgentRole | 'user';
  createdAt: number;
  updatedAt: number;
}

/**
 * Artifact kinds.
 *
 * `video` and `playlist` exist because a media answer is not prose: the console
 * renders them as a player, and their content is a small JSON record rather than
 * a document. Every other kind is text.
 */
export type ArtifactKind = 'code' | 'report' | 'note' | 'data' | 'video' | 'playlist';

export interface Artifact {
  id: string;
  name: string;
  kind: ArtifactKind;
  language?: string;
  content: string;
  author: AgentRole | 'user';
  taskId?: string;
  version: number;
  createdAt: number;
}

/** A typed checkpoint — the part of a session that must survive compaction. */
export interface Checkpoint {
  goal: string;
  /** Where the work actually stands, for a resumed run. */
  state: string;
  decisions: string[];
  constraints: string[];
  /** Approaches already ruled out, so a resumed run does not retry them. */
  rejected: string[];
  nextSteps: string[];
  /** Compacted transcript summary, oldest first. */
  summaries: string[];
  updatedAt: number;
}

/* ─── Limits and budget ───────────────────────────────────────────────────── */

export interface AgentLimits {
  maxTasks: number;
  maxStepsPerTask: number;
  maxTotalSteps: number;
  /** Concurrent subagents. Above 1 only when the caller has their own keys. */
  maxParallel: number;
  maxWallClockMs: number;
  maxTokens: number;
  maxCostUsd: number;
  /** Context fraction (0–1) at which the transcript is compacted. */
  compactAt: number;
  /** Rejections allowed before a task is failed rather than retried. */
  maxRetries: number;
}

export interface BudgetSnapshot {
  steps: number;
  tokens: number;
  costUsd: number;
  elapsedMs: number;
  calls: number;
}

/* ─── Web and media ───────────────────────────────────────────────────────── */

/** What `web_read` gets back from the page-reading endpoint. */
export interface PageRead {
  ok: boolean;
  url: string;
  /** Final URL after redirects, when it differs. */
  finalUrl?: string;
  title?: string;
  text: string;
  /** True when the page was longer than the reader would return. */
  truncated?: boolean;
  /** Set when `ok` is false. */
  error?: string;
}

export interface VideoItem {
  videoId: string;
  title: string;
  channel?: string;
  watchUrl: string;
  embedUrl: string;
  thumbnailUrl: string;
}

export interface VideoResolution {
  ok: boolean;
  query: string;
  best?: VideoItem;
  candidates: VideoItem[];
  error?: string;
}

/* ─── Ambient context ─────────────────────────────────────────────────────── */

/**
 * Coarse location, derived from the visitor's request IP by our own server.
 *
 * Deliberately city-level and never persisted: it is context for phrasing an
 * answer ("tomorrow morning in Mawana"), not a fact worth keeping.
 */
export interface GeoLocation {
  city?: string;
  region?: string;
  country?: string;
  countryCode?: string;
  timeZone?: string;
  /** Always true — IP geolocation is a neighbourhood guess, not a position. */
  approximate: true;
  source: 'ip';
}

export interface AmbientContext {
  capturedAt: number;
  /** ISO 8601 in the visitor's own zone. */
  localISO: string;
  timeZone: string;
  locale: string;
  utcOffsetMinutes: number;
  weekday: string;
  /** e.g. `15 December 2026`. */
  dateLong: string;
  /** e.g. `7:35 pm`. */
  timeShort: string;
  partOfDay: 'late night' | 'morning' | 'afternoon' | 'evening' | 'night';
  location?: GeoLocation;
}

/* ─── The trace ───────────────────────────────────────────────────────────── */

export type AgentEvent =
  | { type: 'session.start'; at: number; goal: string; tier: 'hosted' | 'byok'; models: { orchestrator: string; worker: string; reviewer: string }; agentId?: string }
  | { type: 'agent'; at: number; agentId: string; name: string; reason: 'auto' | 'pinned' | 'fallback'; matched: string[]; tagline?: string }
  | { type: 'plan'; at: number; plan: Plan; raw?: string }
  | { type: 'task.start'; at: number; taskId: string; title: string; role: AgentRole; brief: string }
  | { type: 'task.end'; at: number; taskId: string; status: 'done' | 'failed'; summary: string; artifactId?: string }
  | { type: 'model.start'; at: number; role: AgentRole | 'orchestrator'; taskId?: string; model: string; label: string; step: number }
  | { type: 'model.delta'; at: number; taskId?: string; text: string }
  | { type: 'model.end'; at: number; taskId?: string; model: string; usage: Usage; elapsedMs: number; text: string }
  | { type: 'think'; at: number; taskId?: string; text: string }
  | { type: 'tool.start'; at: number; taskId?: string; tool: ToolName; input: unknown }
  | { type: 'tool.end'; at: number; taskId?: string; tool: ToolName; ok: boolean; content: string; elapsedMs: number; spilledTo?: string }
  | { type: 'delegate'; at: number; parentTaskId?: string; role: AgentRole; brief: string }
  | { type: 'memory.write'; at: number; note: MemoryNote }
  | { type: 'artifact.write'; at: number; artifact: Artifact }
  | { type: 'compaction'; at: number; before: number; after: number; summary: string }
  | { type: 'budget'; at: number; snapshot: BudgetSnapshot }
  | { type: 'approval.request'; at: number; id: string; taskId?: string; tool: ToolName; input: unknown; reason: string }
  | { type: 'approval.resolved'; at: number; id: string; approved: boolean }
  | { type: 'ask'; at: number; question: string; answer?: string }
  | { type: 'warning'; at: number; message: string }
  | { type: 'error'; at: number; message: string; fatal: boolean }
  | { type: 'checkpoint'; at: number; checkpoint: Checkpoint }
  | { type: 'final'; at: number; text: string; artifactIds: string[] }
  | { type: 'done'; at: number; reason: DoneReason; budget: BudgetSnapshot };

export type DoneReason =
  | 'finished'
  | 'cancelled'
  | 'step-budget'
  | 'token-budget'
  | 'cost-budget'
  | 'wall-clock'
  | 'error';

/* ─── Session (what the browser keeps) ────────────────────────────────────── */

export interface PersistedSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  goal: string;
  tier: 'hosted' | 'byok';
  status: 'running' | 'done' | 'failed' | 'stopped';
  /** Capped trace — enough to re-open a session and read what happened. */
  events: AgentEvent[];
  plan: Plan | null;
  checkpoint: Checkpoint | null;
  artifactIds: string[];
  budget: BudgetSnapshot;
  finalText?: string;
}
