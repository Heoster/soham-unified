/**
 * Budgets and guardrails — the part of the harness that says no.
 *
 * ── Why a guardrail is not a prompt line ───────────────────────────────────
 *
 * "Do not use more than N steps" in a system prompt is a suggestion. A model
 * with a plan it likes will happily spend forty steps chasing it, and the person
 * paying watches an empty trace and a growing bill. Every limit here is enforced
 * in code, checked *before* the action that would exceed it, and reported as a
 * typed reason so the UI can say which ceiling was hit instead of "something went
 * wrong".
 *
 * Four ceilings, because they fail in different ways:
 *
 *   • **steps** — the model is looping, and each loop costs a call;
 *   • **tokens** — the context is growing, and each step re-sends more of it;
 *   • **cost** — the model is expensive, and the budget is in money, not tokens;
 *   • **wall clock** — the provider is slow, and the person is waiting.
 *
 * Plus one behavioural guard: a loop detector, because "call the same tool with
 * the same arguments" is the single most common way an agent wastes a run and it
 * is invisible to every budget until the budget is gone.
 */

import type { AgentLimits, BudgetSnapshot, DoneReason, Usage } from './types';

export class Budget {
  private steps = 0;
  private tokens = 0;
  private costUsd = 0;
  private calls = 0;
  private readonly startedAt: number;

  constructor(
    readonly limits: AgentLimits,
    startedAt = Date.now(),
  ) {
    this.startedAt = startedAt;
  }

  get elapsedMs(): number {
    return Date.now() - this.startedAt;
  }

  spendStep(): void {
    this.steps += 1;
  }

  spendCall(usage: Usage): void {
    this.calls += 1;
    this.tokens += usage.promptTokens + usage.completionTokens;
    this.costUsd += usage.costUsd;
  }

  snapshot(): BudgetSnapshot {
    return {
      steps: this.steps,
      tokens: this.tokens,
      costUsd: Math.round(this.costUsd * 1_000_000) / 1_000_000,
      elapsedMs: this.elapsedMs,
      calls: this.calls,
    };
  }

  /**
   * The reason this run must stop now, or `null` to continue.
   *
   * Order matters only for reporting: whichever ceiling is hit first is the one
   * a person needs to read, and the others would be noise.
   */
  stopReason(): DoneReason | null {
    if (this.steps >= this.limits.maxTotalSteps) return 'step-budget';
    if (this.tokens >= this.limits.maxTokens) return 'token-budget';
    if (this.limits.maxCostUsd > 0 && this.costUsd >= this.limits.maxCostUsd) return 'cost-budget';
    if (this.elapsedMs >= this.limits.maxWallClockMs) return 'wall-clock';
    return null;
  }

  /** 0–1 against whichever ceiling is proportionally closest. */
  pressure(): number {
    const ratios = [
      this.steps / this.limits.maxTotalSteps,
      this.tokens / this.limits.maxTokens,
      this.limits.maxCostUsd > 0 ? this.costUsd / this.limits.maxCostUsd : 0,
      this.elapsedMs / this.limits.maxWallClockMs,
    ];
    return Math.min(1, Math.max(...ratios));
  }
}

/* ─── Loop detection ──────────────────────────────────────────────────────── */

/** Stable stringification: key order must not look like a different call. */
export function signatureOf(tool: string, input: unknown): string {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object') {
      return Object.keys(value as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((acc, key) => {
          acc[key] = stable((value as Record<string, unknown>)[key]);
          return acc;
        }, {});
    }
    if (typeof value === 'string') return value.trim().replace(/\s+/g, ' ').toLowerCase();
    return value;
  };

  try {
    return `${tool}:${JSON.stringify(stable(input ?? {}))}`;
  } catch {
    return `${tool}:<unserialisable>`;
  }
}

/**
 * Remembers recent calls and notices repetition.
 *
 * Threshold is three: twice can be legitimate (a retry after a transient
 * failure), three identical calls never is. The detector reports rather than
 * blocks, so the harness can first *tell the model* what it is doing — a nudge
 * recovers more runs than a hard stop — and only then fail the task.
 */
export class LoopDetector {
  private readonly counts = new Map<string, number>();
  private readonly order: string[] = [];

  constructor(private readonly threshold = 3, private readonly window = 12) {}

  observe(tool: string, input: unknown): { signature: string; count: number; looping: boolean } {
    const signature = signatureOf(tool, input);
    const count = (this.counts.get(signature) ?? 0) + 1;
    this.counts.set(signature, count);

    this.order.push(signature);
    if (this.order.length > this.window) {
      const evicted = this.order.shift();
      if (evicted) {
        const current = this.counts.get(evicted) ?? 0;
        if (current <= 1) this.counts.delete(evicted);
        else this.counts.set(evicted, current - 1);
      }
    }

    return { signature, count, looping: count >= this.threshold };
  }

  /** Text to append to the next prompt when a loop is detected. */
  static nudge(tool: string): string {
    return [
      `You have already called \`${tool}\` with these exact arguments and it produced nothing new.`,
      'Do not repeat it. Either use what you have, try a materially different approach, or write <final>',
      'explaining what is blocking you.',
    ].join(' ');
  }
}

/* ─── Per-task step counter ───────────────────────────────────────────────── */

export interface TaskStop {
  stop: boolean;
  reason: 'steps' | 'budget' | null;
  detail?: DoneReason;
}

/**
 * Should this task get another step?
 *
 * Two separate ceilings: the task's own (a worker that needs twelve steps to do
 * one narrow job is not working, it is wandering) and the run's (already covered
 * by `Budget.stopReason`). Checked in that order so the message blames the right
 * one.
 */
export function checkTaskStep(step: number, limits: AgentLimits, budget: Budget): TaskStop {
  if (step >= limits.maxStepsPerTask) return { stop: true, reason: 'steps' };
  const detail = budget.stopReason();
  if (detail) return { stop: true, reason: 'budget', detail };
  return { stop: false, reason: null };
}
