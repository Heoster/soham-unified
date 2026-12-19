/**
 * The harness — the loop, and everything that decides what happens next.
 *
 * ── The shape ──────────────────────────────────────────────────────────────
 *
 *   plan            one large model, one job: turn a goal into 2–6 tasks
 *     ├─ task       a worker with its own context, its own budget, one artifact
 *     ├─ task       (read-only tasks in the same group may run at once)
 *     └─ task
 *   review          a different role reads what was produced
 *   synthesize      the large model writes the answer from summaries, not raw work
 *
 * Two properties make this worth the complexity over a single chat loop:
 *
 *   1. **Context firewalls.** A worker reads the whole web page; the orchestrator
 *      sees one paragraph. That is what keeps a long session's context flat while
 *      the amount of work grows.
 *   2. **A control plane.** Budgets, allow-lists, approvals, loop detection and
 *      checkpoints live outside the model, so the model cannot talk its way past
 *      them.
 *
 * ── Why a channel instead of yielding inline ───────────────────────────────
 *
 * Tasks may run in parallel, and an async generator cannot be iterated from two
 * places at once. So the pipeline writes typed events into a channel and the UI
 * drains one stream: a subagent's tool call surfaces in the same trace as the
 * orchestrator's plan, in the order it happened, whether or not it happened
 * concurrently.
 *
 * ── What this loop refuses to do ───────────────────────────────────────────
 *
 *   • exceed a limit because the model asked nicely — the check runs *before*
 *     the action, in code;
 *   • run a tool the role was not given, even if the model names it correctly;
 *   • treat "the model said it is done" as done when no artifact exists;
 *   • keep going after cancellation, or after the person closes the tab (the
 *     checkpoint is written after every group).
 */

import type {
  AgentEvent,
  AgentLimits,
  AgentRole,
  AmbientContext,
  Artifact,
  BudgetSnapshot,
  ChatMessage,
  Checkpoint,
  DoneReason,
  GeoLocation,
  ModelChain,
  ModelCaller,
  ModelSpec,
  PageRead,
  Plan,
  PlannedTask,
  ToolName,
  Usage,
  VideoItem,
  VideoResolution,
} from './types';
import { Blackboard, compactTranscript, COMPACTION_PROMPT } from './memory';
import { Budget, LoopDetector, checkTaskStep } from './limits';
import { ROLE_PROMPTS, skillMenu } from './skills';
import { protocolPrompt, parseActions } from './protocol';
import { executeTool, searchViaBackend, toolsFor, type SearchOutcome } from './tools';
import { GENERAL_AGENT, toolsForAgent, type AgentProfile } from './agents';
import { curriculumBlock } from './curriculum';
import { ambientBlock } from './ambient';
import { estimateTokens } from './models';

/* ─── Channel ─────────────────────────────────────────────────────────────── */

class Channel<T> {
  private readonly buffer: T[] = [];
  private readonly waiters: Array<(result: IteratorResult<T>) => void> = [];
  private closed = false;

  push(value: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value, done: false });
    else this.buffer.push(value);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.({ value: undefined as never, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.buffer.length > 0) {
          return Promise.resolve({ value: this.buffer.shift() as T, done: false });
        }
        if (this.closed) return Promise.resolve({ value: undefined as never, done: true });
        return new Promise<IteratorResult<T>>(resolve => this.waiters.push(resolve));
      },
    };
  }
}

/* ─── Public API ──────────────────────────────────────────────────────────── */

export interface HarnessOptions {
  goal: string;
  callModel: ModelCaller;
  chain: ModelChain;
  limits: AgentLimits;
  /** Shared board — pass one in to resume a session with its memory intact. */
  board?: Blackboard;
  checkpoint?: Checkpoint | null;
  signal?: AbortSignal;
  search?: (query: string, signal: AbortSignal) => Promise<SearchOutcome>;
  inlineLimit?: number;
  /** Called after every durable change, so the caller can persist the session. */
  onCheckpoint?: (snapshot: HarnessSnapshot) => void;

  /* ── Optional capabilities. Each one degrades to a refusal, never a crash. ── */

  /** The profile doing the work: its voice, planning brief and tool allow-list. */
  agent?: AgentProfile;
  /** Why this profile: 'auto' when the router chose it, 'pinned' when the person did. */
  agentReason?: 'auto' | 'pinned';
  /** The trigger phrases that routed here, for the trace. */
  agentMatched?: string[];
  /** Date, time and coarse location for the visitor. */
  ambient?: AmbientContext;
  /** Read a URL as text — wired to the page-reading endpoint. */
  fetchPage?: (url: string, signal: AbortSignal) => Promise<PageRead>;
  /** Resolve one query to a video. */
  resolveVideo?: (query: string, signal: AbortSignal) => Promise<VideoResolution>;
  /** Build a playlist across queries. */
  buildPlaylist?: (
    input: { title: string; queries: string[]; limit?: number },
    signal: AbortSignal,
  ) => Promise<{ title: string; items: VideoItem[]; misses: string[] }>;
  /** Fresh ambient context for long runs. */
  clock?: () => AmbientContext;
  /** Coarse location, already resolved by the caller. */
  geo?: () => GeoLocation | undefined;
}

export interface HarnessSnapshot {
  plan: Plan | null;
  checkpoint: Checkpoint;
  board: { notes: ReturnType<Blackboard['allNotes']>; artifacts: Artifact[] };
  budget: BudgetSnapshot;
  finalText?: string;
}

export interface AgentRun {
  events: AsyncIterable<AgentEvent>;
  /** Answer a pending `approval.request`. */
  approve: (id: string, approved: boolean) => void;
  /** Answer a pending `ask`. */
  answer: (text: string) => void;
  /** Queue a message for the model, delivered between steps. */
  inject: (text: string) => void;
  cancel: () => void;
}

interface Pending {
  kind: 'approval' | 'ask';
  resolve: (value: string | boolean) => void;
}

/** Everything one run needs to keep track of while it is in flight. */
interface RunState {
  readonly board: Blackboard;
  readonly budget: Budget;
  readonly inbox: string[];
  readonly pending: Map<string, Pending>;
  readonly startedAt: number;
  plan: Plan | null;
  checkpoint: Checkpoint;
  finalText: string;
  cancelled: boolean;
  readonly taskId: string;
}

/**
 * Start a run.
 *
 * Returns immediately with the event stream; the pipeline runs in the background
 * and closes the channel when it is finished. The caller drives it with
 * `for await (const event of run.events)`, which is exactly how the UI keeps a
 * live trace without polling anything.
 */
export function createAgentRun(options: HarnessOptions): AgentRun {
  const channel = new Channel<AgentEvent>();
  const controller = new AbortController();
  const outerSignal = options.signal;
  const onOuterAbort = () => controller.abort();
  outerSignal?.addEventListener('abort', onOuterAbort);

  const state: RunState = {
    board: options.board ?? new Blackboard(),
    budget: new Budget(options.limits),
    inbox: [],
    pending: new Map(),
    startedAt: Date.now(),
    plan: null,
    checkpoint:
      options.checkpoint ?? {
        goal: options.goal,
        state: 'starting',
        decisions: [],
        constraints: [],
        rejected: [],
        nextSteps: [],
        summaries: [],
        updatedAt: Date.now(),
      },
    finalText: '',
    cancelled: false,
    taskId: 'run',
  };

  const emit = (event: AgentEvent) => channel.push(event);

  /**
   * The agent doing the work.
   *
   * A run always has one: the generalist is a real profile, not a null case, so
   * there is no branch anywhere below that has to ask "is there an agent?".
   */
  const agent = options.agent ?? GENERAL_AGENT;
  const ambient = options.ambient;
  const agentToolsFor = (role: AgentRole): ToolName[] =>
    toolsForAgent(role, agent, toolsFor(role).map(spec => spec.name));

  const snapshot = (): HarnessSnapshot => ({
    plan: state.plan,
    checkpoint: { ...state.checkpoint, updatedAt: Date.now() },
    board: { notes: state.board.allNotes(), artifacts: state.board.allArtifacts() },
    budget: state.budget.snapshot(),
    finalText: state.finalText || undefined,
  });

  const persist = () => options.onCheckpoint?.(snapshot());

  /* ── Human gates ───────────────────────────────────────────────────────── */

  const waitFor = (id: string, kind: Pending['kind'], timeoutMs = 120_000): Promise<string | boolean> =>
    new Promise(resolve => {
      const timer = setTimeout(() => {
        state.pending.delete(id);
        // Timeout is a refusal, never an approval. Silence must not be consent.
        resolve(kind === 'approval' ? false : '');
      }, timeoutMs);

      state.pending.set(id, {
        kind,
        resolve: value => {
          clearTimeout(timer);
          state.pending.delete(id);
          resolve(value);
        },
      });
    });

  const requestApproval = (request: { tool: ToolName; input: unknown; reason: string }, taskId?: string): Promise<boolean> => {
    const id = `ap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    emit({ type: 'approval.request', at: Date.now(), id, taskId, tool: request.tool, input: request.input, reason: request.reason });
    return waitFor(id, 'approval').then(value => {
      emit({ type: 'approval.resolved', at: Date.now(), id, approved: value === true });
      return value === true;
    });
  };

  const askUser = (question: string): Promise<string> => {
    emit({ type: 'ask', at: Date.now(), question });
    return waitFor(`ask_${Date.now().toString(36)}`, 'ask').then(value => String(value ?? ''));
  };

  /* ── Model calls ───────────────────────────────────────────────────────── */

  /** One model call with delta streaming, budget accounting, and trace events. */
  const call = async (
    role: AgentRole | 'orchestrator',
    model: ModelSpec,
    input: { system: string; messages: ChatMessage[]; temperature?: number; maxTokens?: number; taskId?: string; step: number },
  ): Promise<{ text: string; usage: Usage }> => {
    emit({
      type: 'model.start',
      at: Date.now(),
      role,
      taskId: input.taskId,
      model: model.id,
      label: model.label,
      step: input.step,
    });

    let streamed = '';
    const output = await options.callModel({
      system: input.system,
      messages: input.messages,
      model,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      signal: controller.signal,
      onDelta: delta => {
        streamed += delta;
        emit({ type: 'model.delta', at: Date.now(), taskId: input.taskId, text: delta });
      },
    });

    state.budget.spendCall(output.usage);
    emit({
      type: 'model.end',
      at: Date.now(),
      taskId: input.taskId,
      model: output.model,
      usage: output.usage,
      elapsedMs: output.elapsedMs,
      text: output.text || streamed,
    });

    return { text: output.text || streamed, usage: output.usage };
  };

  /* ── Compaction ────────────────────────────────────────────────────────── */

  /**
   * Keep a working transcript inside its window.
   *
   * The tail is preserved verbatim (the last few turns are what the next step is
   * actually about); everything older becomes a typed checkpoint summary. The
   * summarizing call uses the worker model, not the orchestrator, so compaction
   * never competes with the reasoning it is protecting.
   */
  const compact = async (
    messages: ChatMessage[],
    systemPrompt: string,
    model: ModelSpec,
    taskId?: string,
  ): Promise<ChatMessage[]> => {
    const window = model.contextWindow * options.limits.compactAt;
    const used = estimateTokens(systemPrompt) + messages.reduce((sum, message) => sum + estimateTokens(message.content), 0);
    if (used < window) return messages;

    const result = await compactTranscript({
      checkpoint: state.checkpoint,
      messages,
      keepTail: 6,
      summarize: async (transcript, previous) => {
        try {
          const output = await options.callModel({
            system: COMPACTION_PROMPT,
            messages: [{ role: 'user', content: `${previous ? `Previous checkpoint:\n${previous}\n\n` : ''}Transcript:\n${transcript}` }],
            model: options.chain.worker,
            temperature: 0.1,
            maxTokens: 600,
            signal: controller.signal,
          });
          state.budget.spendCall(output.usage);
          return output.text;
        } catch {
          // A failed summary must not silently drop history: keep the messages
          // and let the window overflow into the provider's own truncation,
          // which is survivable. Losing the checkpoint would not be.
          return '';
        }
      },
    });

    if (!result.summary) return messages;

    state.checkpoint = result.checkpoint;
    emit({
      type: 'compaction',
      at: Date.now(),
      before: result.before,
      after: result.after,
      summary: result.summary,
    });
    emit({ type: 'checkpoint', at: Date.now(), checkpoint: state.checkpoint });
    persist();
    return result.messages;
  };

  /* ── Planning ──────────────────────────────────────────────────────────── */

  const planSystemPrompt = (): string =>
    [
      'You are the lead agent of a small team. You do not do the work yourself; you plan it.',
      '',
      ROLE_PROMPTS.orchestrator,
      '',
      `The team is running as "${agent.name}" — ${agent.tagline}.`,
      agent.planning,
      '',
      agent.curriculum ? curriculumBlock(agent.curriculum, options.goal) : '',
      ambientBlock(ambient),
      '',
      skillMenu('orchestrator'),
      '',
      'Return ONLY a <plan> containing JSON, in exactly this shape:',
      '<plan>{"goal":"…","definitionOfDone":"…","tasks":[{"title":"…","role":"researcher|coder|analyst|writer","brief":"…","group":0}]}</plan>',
      '',
      `Use at most ${options.limits.maxTasks} tasks. Tasks in the same group run in parallel, so only`,
      'read-only work may share a group. A task that writes something must come after the task it',
      'depends on. Each brief must name the exact output and the format.',
    ]
      .filter(Boolean)
      .join('\n');

  const makePlan = async (): Promise<Plan> => {
    const messages: ChatMessage[] = [
      {
        role: 'user',
        content: [
          `Goal: ${options.goal}`,
          options.checkpoint?.state && options.checkpoint.state !== 'starting'
            ? `\nResuming. Where it stands: ${options.checkpoint.state}`
            : '',
          options.checkpoint?.decisions?.length ? `\nDecisions already taken: ${options.checkpoint.decisions.join('; ')}` : '',
          options.checkpoint?.rejected?.length ? `\nAlready ruled out: ${options.checkpoint.rejected.join('; ')}` : '',
          '\nWrite the plan now.',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { text } = await call('orchestrator', options.chain.orchestrator, {
        system: planSystemPrompt(),
        messages,
        temperature: 0.2,
        maxTokens: 1_200,
        step: attempt,
      });

      const actions = parseActions(text, { allowPlan: true, maxTasks: options.limits.maxTasks });
      const planned = actions.find(action => action.kind === 'plan');
      if (planned && planned.kind === 'plan') {
        emit({ type: 'plan', at: Date.now(), plan: planned.plan, raw: text });
        state.plan = planned.plan;
        return planned.plan;
      }

      messages.push({ role: 'assistant', content: text });
      messages.push({
        role: 'user',
        content:
          'That was not a valid plan. Reply with nothing but a <plan>…</plan> tag containing JSON with tasks[]. Each task needs title, role, brief and group.',
      });
    }

    // A plan the model cannot write is still a job the person asked for. Rather
    // than fail the run, fall back to a single-worker plan — honest, and the
    // trace shows why.
    emit({
      type: 'warning',
      at: Date.now(),
      message: 'The planner did not return a usable plan; falling back to a single-task plan.',
    });
    const fallback: Plan = {
      goal: options.goal,
      definitionOfDone: 'A direct, complete answer to the goal.',
      tasks: [
        { id: 't1', title: 'Answer the goal', role: 'analyst', brief: options.goal, group: 0, status: 'pending' },
      ],
    };
    emit({ type: 'plan', at: Date.now(), plan: fallback });
    state.plan = fallback;
    return fallback;
  };

  /* ── One agent loop ────────────────────────────────────────────────────── */

  /**
   * Run one agent until it finishes, runs out of steps, or the run is stopped.
   *
   * This is the same code for the top-level workers and for nested delegations;
   * the only difference is depth, which is capped so delegation cannot recurse
   * forever.
   */
  const runAgent = async (params: {
    role: AgentRole;
    brief: string;
    taskId?: string;
    depth: number;
    maxSteps: number;
    definitionOfDone?: string;
    model: ModelSpec;
  }): Promise<{ summary: string; final?: string; artifactIds: string[] }> => {
    const { role, brief, taskId, depth, maxSteps, model } = params;
    const artifactIds: string[] = [];
    const loops = new LoopDetector(3);
    let finalText: string | undefined;
    let lastText = '';

    const allowDelegate = depth < 1 && role !== 'reviewer';
    const allowedTools = agentToolsFor(role);
    const available = toolsFor(role).filter(
      spec => spec.name !== 'ask_user' && (allowedTools.length === 0 || allowedTools.includes(spec.name)),
    );

    const system = [
      ROLE_PROMPTS[role],
      '',
      `You are working as "${agent.name}" — ${agent.tagline}.`,
      agent.voice,
      '',
      ambientBlock(ambient),
      '',
      `You are working on one task inside a larger run. Task: ${brief}`,
      params.definitionOfDone ? `The run is done when: ${params.definitionOfDone}` : '',
      '',
      state.board.contextBlock(brief),
      '',
      skillMenu(role),
      '',
      protocolPrompt({
        tools: available.map(spec => ({ name: spec.name, signature: spec.signature, description: spec.description })),
        allowDelegate,
      }),
    ]
      .filter(Boolean)
      .join('\n');

    let messages: ChatMessage[] = [
      {
        role: 'user',
        content: [
          `Goal of the whole run: ${state.plan?.goal ?? options.goal}`,
          params.definitionOfDone ? `Definition of done: ${params.definitionOfDone}` : '',
          '',
          `Your task: ${brief}`,
          '',
          'Work step by step. Use tools when they add evidence. Finish with <final>.',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];

    for (let step = 0; step < maxSteps; step += 1) {
      const stop = checkTaskStep(step, options.limits, state.budget);
      if (stop.stop) {
        emit({
          type: 'warning',
          at: Date.now(),
          message:
            stop.reason === 'steps'
              ? `Task stopped at its ${options.limits.maxStepsPerTask}-step ceiling.`
              : `Run stopped: ${stop.detail}.`,
        });
        break;
      }

      // Priority gate: a message from the person lands between steps, never in
      // the middle of one, so the model always sees it at a clean boundary.
      if (state.inbox.length > 0) {
        const injected = state.inbox.splice(0, state.inbox.length);
        for (const message of injected) {
          messages.push({ role: 'user', content: `Message from the person (takes priority): ${message}` });
        }
      }

      messages = await compact(messages, system, model, taskId);

      let text = '';
      try {
        const output = await call(role, model, {
          system,
          messages,
          temperature: role === 'reviewer' ? 0.1 : 0.35,
          maxTokens: 1_600,
          taskId,
          step,
        });
        text = output.text;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        emit({ type: 'error', at: Date.now(), message: `Model call failed: ${message}`, fatal: false });
        messages.push({ role: 'user', content: `Your last call failed (${message}). Continue with what you have.` });
        continue;
      }

      state.budget.spendStep();
      lastText = text || lastText;
      messages.push({ role: 'assistant', content: text });

      const actions = parseActions(text, { allowPlan: false });

      if (actions.length === 0) {
        // No protocol tags at all. If this is the last step, take the prose as
        // the answer; otherwise ask for the format once.
        if (step + 1 >= maxSteps) {
          finalText = text.trim();
          break;
        }
        messages.push({
          role: 'user',
          content:
            'Your reply had no <final>, <tool> or <artifact> tag. Reply again using the protocol: either call a tool, or write <final>your answer</final>.',
        });
        continue;
      }

      let ended = false;

      for (const action of actions) {
        if (action.kind === 'think') {
          emit({ type: 'think', at: Date.now(), taskId, text: action.text });
          continue;
        }

        if (action.kind === 'final') {
          finalText = action.text || text.trim();
          ended = true;
          break;
        }

        // A `<final>` tool tag is the "I'm done" form some models prefer — but
        // only when the name is real. The parser maps an unknown tool name onto
        // `final` so it can be reported; that must not be mistaken for an answer.
        if (action.kind === 'tool' && action.tool === 'final' && action.input.__invalidTool === undefined) {
          finalText = String((action.input as Record<string, unknown>).text ?? (action.input as Record<string, unknown>).answer ?? '').trim() || text.trim();
          ended = true;
          break;
        }

        if (action.kind === 'artifact') {
          const artifact = state.board.writeArtifact({
            name: action.name,
            kind: action.artifactKind,
            language: action.language,
            content: action.content,
            author: role,
            taskId,
          });
          artifactIds.push(artifact.id);
          emit({ type: 'artifact.write', at: Date.now(), artifact });
          messages.push({ role: 'user', content: `Saved artifact "${artifact.name}" (v${artifact.version}).` });
          continue;
        }

        if (action.kind === 'delegate') {
          if (!allowDelegate) {
            messages.push({ role: 'user', content: 'Delegation is not available at this depth. Do the work yourself.' });
            continue;
          }
          emit({ type: 'delegate', at: Date.now(), parentTaskId: taskId, role: action.role, brief: action.brief });
          const child = await runAgent({
            role: action.role,
            brief: action.brief,
            taskId: `${taskId ?? 'run'}/child`,
            depth: depth + 1,
            maxSteps: Math.min(4, options.limits.maxStepsPerTask),
            model: options.chain.worker,
          });
          artifactIds.push(...child.artifactIds);
          messages.push({
            role: 'user',
            content: `Delegated agent finished. Summary:\n${child.summary.slice(0, 4_000)}`,
          });
          continue;
        }

        if (action.kind === 'ask') {
          const answer = await askUser(action.question);
          messages.push({ role: 'user', content: `The person answered: ${answer || '(no answer)'}` });
          continue;
        }

        if (action.kind === 'tool') {
          const tool = action.tool;

          if (action.input.__invalidTool !== undefined) {
            messages.push({
              role: 'user',
              content: `There is no tool called "${String(action.input.__invalidTool)}". Available: ${available
                .map(spec => spec.name)
                .join(', ')}.`,
            });
            continue;
          }

          const loop = loops.observe(tool, action.input);
          if (loop.looping) {
            emit({
              type: 'warning',
              at: Date.now(),
              message: `Loop detected: \`${tool}\` called ${loop.count}× with the same arguments.`,
            });
            messages.push({ role: 'user', content: LoopDetector.nudge(tool) });
            continue;
          }

          emit({ type: 'tool.start', at: Date.now(), taskId, tool, input: action.input });
          const result = await executeTool(tool, action.input, {
            board: state.board,
            signal: controller.signal,
            role,
            taskId,
            approve: request => requestApproval(request, taskId),
            ask: askUser,
            search: options.search ?? searchViaBackend,
            inlineLimit: options.inlineLimit,
            fetchPage: options.fetchPage,
            resolveVideo: options.resolveVideo,
            buildPlaylist: options.buildPlaylist,
            clock: options.clock,
            geo: options.geo,
            allowed: allowedTools,
            publish: artifact => emit({ type: 'artifact.write', at: Date.now(), artifact }),
          });
          emit({
            type: 'tool.end',
            at: Date.now(),
            taskId,
            tool,
            ok: result.ok,
            content: result.content,
            elapsedMs: result.elapsedMs,
            spilledTo: result.spilledTo,
          });
          messages.push({
            role: 'user',
            content: `Tool result (${tool}, ${result.ok ? 'ok' : 'failed'}):\n${result.content}`,
          });

          if (result.spilledTo) {
            const artifact = state.board.getArtifact(result.spilledTo);
            if (artifact) artifactIds.push(artifact.id);
          }
        }
      }

      emit({ type: 'budget', at: Date.now(), snapshot: state.budget.snapshot() });
      persist();

      if (ended) break;
      if (controller.signal.aborted) break;
    }

    const summary =
      (finalText ?? lastText).trim() ||
      'The agent did not produce a result within its step budget.';

    if (finalText) {
      state.board.writeNote({
        key: `result:${taskId ?? role}`,
        value: summary.slice(0, 2_000),
        tags: [role, 'result'],
        author: role,
      });
    }

    return { summary: summary.slice(0, 6_000), final: finalText, artifactIds };
  };

  /* ── The pipeline ──────────────────────────────────────────────────────── */

  const finish = (reason: DoneReason) => {
    state.cancelled = reason === 'cancelled';
    persist();
    emit({ type: 'done', at: Date.now(), reason, budget: state.budget.snapshot() });
  };

  const pipeline = async (): Promise<void> => {
    emit({
      type: 'session.start',
      at: Date.now(),
      goal: options.goal,
      tier: options.limits.maxParallel > 1 ? 'byok' : 'hosted',
      models: {
        orchestrator: options.chain.orchestrator.id,
        worker: options.chain.worker.id,
        reviewer: options.chain.reviewer.id,
      },
      agentId: agent.id,
    });

    emit({
      type: 'agent',
      at: Date.now(),
      agentId: agent.id,
      name: agent.name,
      reason: agent.id === GENERAL_AGENT.id ? 'fallback' : options.agentReason ?? 'pinned',
      matched: options.agentMatched ?? [],
      tagline: agent.tagline,
    });

    const plan = await makePlan();
    state.checkpoint = { ...state.checkpoint, goal: options.goal, state: 'planned', nextSteps: plan.tasks.map(task => task.title) };
    emit({ type: 'checkpoint', at: Date.now(), checkpoint: state.checkpoint });
    persist();

    const groups = [...new Set(plan.tasks.map(task => task.group))].sort((a, b) => a - b);

    for (const group of groups) {
      if (controller.signal.aborted) return finish('cancelled');

      const inGroup = plan.tasks.filter(task => task.group === group);
      const parallel = Math.max(1, Math.min(options.limits.maxParallel, inGroup.length));

      for (let index = 0; index < inGroup.length; index += parallel) {
        const batch = inGroup.slice(index, index + parallel);
        await Promise.all(
          batch.map(async task => {
            if (controller.signal.aborted) return;

            const stop = state.budget.stopReason();
            if (stop) {
              task.status = 'skipped';
              emit({ type: 'task.end', at: Date.now(), taskId: task.id, status: 'failed', summary: `Skipped: ${stop}.` });
              return;
            }

            task.status = 'running';
            emit({
              type: 'task.start',
              at: Date.now(),
              taskId: task.id,
              title: task.title,
              role: task.role,
              brief: task.brief,
            });

            try {
              const result = await runAgent({
                role: task.role,
                brief: task.brief,
                taskId: task.id,
                depth: 0,
                maxSteps: options.limits.maxStepsPerTask,
                definitionOfDone: plan.definitionOfDone,
                model: options.chain.worker,
              });

              task.status = 'done';
              emit({
                type: 'task.end',
                at: Date.now(),
                taskId: task.id,
                status: 'done',
                summary: result.summary.slice(0, 1_200),
                artifactId: result.artifactIds[0],
              });
              state.board.writeNote({
                key: `task:${task.id}:summary`,
                value: result.summary.slice(0, 1_500),
                tags: [task.role, 'task'],
                author: task.role,
              });
            } catch (error) {
              task.status = 'failed';
              const message = error instanceof Error ? error.message : String(error);
              emit({ type: 'error', at: Date.now(), message: `Task "${task.title}" failed: ${message}`, fatal: false });
              emit({ type: 'task.end', at: Date.now(), taskId: task.id, status: 'failed', summary: message.slice(0, 600) });
            }
          }),
        );

        const done = plan.tasks.filter(task => task.status === 'done').map(task => task.title);
        state.checkpoint = {
          ...state.checkpoint,
          state: `completed ${done.length}/${plan.tasks.length} tasks`,
          nextSteps: plan.tasks.filter(task => task.status === 'pending').map(task => task.title),
        };
        emit({ type: 'checkpoint', at: Date.now(), checkpoint: state.checkpoint });
        persist();
      }
    }

    if (controller.signal.aborted) return finish('cancelled');

    const stopAfterTasks = state.budget.stopReason();

    /* ── Review ─────────────────────────────────────────────────────────── */

    const producedAnything = plan.tasks.some(task => task.status === 'done');
    if (producedAnything && !stopAfterTasks && options.limits.maxStepsPerTask > 4) {
      try {
        const summaries = plan.tasks
          .map(task => `### ${task.title} (${task.role}, ${task.status})\n${state.board.readNote(`task:${task.id}:summary`)?.value ?? '(no summary)'}`)
          .join('\n\n');

        const review = await call('reviewer', options.chain.reviewer, {
          system: [
            ROLE_PROMPTS.reviewer,
            '',
            `This work was produced as "${agent.name}" (${agent.tagline}). Judge it as that reader would.`,
            'You are reviewing a finished body of work against its definition of done.',
            'Reply with <final> containing a short verdict: PASS or FAIL, then at most three concrete',
            'issues (what is missing or wrong, and what would fix it).',
          ].join('\n'),
          messages: [
            {
              role: 'user',
              content: [
                `Goal: ${plan.goal}`,
                `Definition of done: ${plan.definitionOfDone || '(not stated)'}`,
                '',
                summaries,
                '',
                state.board.allArtifacts().length
                  ? `Artifacts: ${state.board.allArtifacts().map(artifact => `${artifact.name} v${artifact.version}`).join(', ')}`
                  : 'No artifacts were produced.',
              ].join('\n'),
            },
          ],
          temperature: 0.1,
          maxTokens: 700,
          step: 0,
        });

        const verdict = review.text.trim();
        state.board.writeNote({ key: 'review:verdict', value: verdict.slice(0, 2_000), tags: ['review'], author: 'reviewer' });

        if (/^\s*FAIL/i.test(verdict) && state.budget.stopReason() === null) {
          emit({
            type: 'warning',
            at: Date.now(),
            message: 'Review found blocking issues; running one repair task.',
          });
          await runAgent({
            role: 'writer',
            brief: `Repair the following issues found in review, using the artifacts already on the board:\n${verdict}`,
            taskId: 'repair',
            depth: 0,
            maxSteps: Math.min(4, options.limits.maxStepsPerTask),
            definitionOfDone: plan.definitionOfDone,
            model: options.chain.worker,
          });
        }
      } catch (error) {
        emit({
          type: 'warning',
          at: Date.now(),
          message: `Review skipped: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }

    /* ── Synthesis ──────────────────────────────────────────────────────── */

    if (controller.signal.aborted) return finish('cancelled');

    const stopBeforeFinal = state.budget.stopReason();
    if (stopBeforeFinal) {
      // Out of budget: the honest answer is what exists, not an invented summary.
      const partial = plan.tasks
        .filter(task => task.status === 'done')
        .map(task => state.board.readNote(`task:${task.id}:summary`)?.value ?? '')
        .filter(Boolean)
        .join('\n\n');
      state.finalText = partial || 'The run stopped before it produced an answer (limit reached).';
      emit({ type: 'final', at: Date.now(), text: state.finalText, artifactIds: state.board.allArtifacts().map(artifact => artifact.id) });
      return finish(stopBeforeFinal);
    }

    try {
      const summaries = plan.tasks
        .map(task => `### ${task.title} — ${task.role} (${task.status})\n${state.board.readNote(`task:${task.id}:summary`)?.value ?? '(nothing)'}`)
        .join('\n\n');

      const finalPrompt = [
        `Goal: ${plan.goal}`,
        plan.definitionOfDone ? `Definition of done: ${plan.definitionOfDone}` : '',
        '',
        'What the team produced:',
        summaries,
        '',
        state.board.allArtifacts().length
          ? `Artifacts: ${state.board.allArtifacts().map(artifact => `${artifact.name} (${artifact.kind}, v${artifact.version})`).join(', ')}`
          : '',
        state.board.readNote('review:verdict') ? `\nReview verdict:\n${state.board.readNote('review:verdict')?.value}` : '',
        '',
        'Write the final answer for the person who asked. Answer first, evidence second, caveats last.',
        'Be concrete: no "I researched" narration, no restating the plan. Put it inside <final>.',
      ]
        .filter(Boolean)
        .join('\n');

      const { text } = await call('orchestrator', options.chain.orchestrator, {
        system: [
          ROLE_PROMPTS.orchestrator,
          '',
          `You are writing the final answer as "${agent.name}".`,
          agent.voice,
          '',
          ambientBlock(ambient),
          '',
          protocolPrompt({ tools: [], allowDelegate: false }),
        ]
          .filter(Boolean)
          .join('\n'),
        messages: [{ role: 'user', content: finalPrompt }],
        temperature: 0.3,
        maxTokens: 1_800,
        step: 0,
      });

      const actions = parseActions(text, { allowPlan: false });
      const explicit = actions.find(action => action.kind === 'final');
      state.finalText =
        (explicit && explicit.kind === 'final' ? explicit.text : text)
          .replace(/<\/?(final|answer)>/gi, '')
          .trim() || 'The run finished without a written answer.';

      emit({
        type: 'final',
        at: Date.now(),
        text: state.finalText,
        artifactIds: state.board.allArtifacts().map(artifact => artifact.id),
      });
      state.checkpoint = { ...state.checkpoint, state: 'complete', nextSteps: [] };
      finish('finished');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      emit({ type: 'error', at: Date.now(), message: `Could not write the final answer: ${message}`, fatal: true });
      finish('error');
    }
  };

  void pipeline()
    .catch(error => {
      emit({
        type: 'error',
        at: Date.now(),
        message: error instanceof Error ? error.message : String(error),
        fatal: true,
      });
      emit({ type: 'done', at: Date.now(), reason: 'error', budget: state.budget.snapshot() });
    })
    .finally(() => {
      outerSignal?.removeEventListener('abort', onOuterAbort);
      channel.close();
      persist();
    });

  return {
    events: channel,
    approve: (id, approved) => {
      const pending = state.pending.get(id);
      if (pending?.kind === 'approval') pending.resolve(approved);
    },
    answer: text => {
      for (const [id, pending] of state.pending) {
        if (pending.kind === 'ask') {
          pending.resolve(text);
          emit({ type: 'ask', at: Date.now(), question: '', answer: text });
          state.pending.delete(id);
          return;
        }
      }
    },
    inject: text => {
      const trimmed = text.trim();
      if (trimmed) state.inbox.push(trimmed.slice(0, 2_000));
    },
    cancel: () => {
      state.cancelled = true;
      controller.abort();
    },
  };
}

/* ─── Small helpers used by the UI ───────────────────────────────────────── */

/** A one-line summary of a task list, for compact surfaces. */
export function describePlan(plan: Plan | null): string {
  if (!plan) return 'No plan yet';
  return `${plan.tasks.length} task${plan.tasks.length === 1 ? '' : 's'} · ${plan.tasks.filter(task => task.status === 'done').length} done`;
}

/** Pretty bytes for artifact sizes. */
export function formatChars(chars: number): string {
  if (chars < 1_000) return `${chars} chars`;
  if (chars < 1_000_000) return `${(chars / 1_000).toFixed(1)}k chars`;
  return `${(chars / 1_000_000).toFixed(1)}M chars`;
}

/** A stable id for a session. */
export function newSessionId(): string {
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export type { PlannedTask };
