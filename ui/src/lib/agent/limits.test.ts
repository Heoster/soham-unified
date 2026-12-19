/**
 * Budgets and loop detection.
 *
 * These are the guarantees a person relies on without reading the code: the run
 * stops, and it stops for a reason you can read.
 */

import { describe, expect, it } from 'vitest';

import { Budget, LoopDetector, checkTaskStep, signatureOf } from './limits';
import { LIMIT_TIERS, costOf, estimateTokens, mergeLimits } from './models';
import type { AgentLimits, Usage } from './types';

const usage = (promptTokens: number, completionTokens: number, costUsd = 0): Usage => ({
  promptTokens,
  completionTokens,
  costUsd,
});

const limits = (patch: Partial<AgentLimits> = {}): AgentLimits => ({
  ...LIMIT_TIERS.hosted,
  ...patch,
});

describe('Budget', () => {
  it('counts steps, tokens, calls and cost', () => {
    const budget = new Budget(limits());
    budget.spendStep();
    budget.spendCall(usage(100, 50, 0.002));
    budget.spendCall(usage(200, 100, 0.003));

    expect(budget.snapshot()).toMatchObject({ steps: 1, tokens: 450, calls: 2, costUsd: 0.005 });
  });

  it('stops at the step ceiling', () => {
    const budget = new Budget(limits({ maxTotalSteps: 2 }));
    budget.spendStep();
    expect(budget.stopReason()).toBeNull();
    budget.spendStep();
    expect(budget.stopReason()).toBe('step-budget');
  });

  it('stops at the token ceiling before the step ceiling', () => {
    const budget = new Budget(limits({ maxTotalSteps: 100, maxTokens: 1_000 }));
    budget.spendCall(usage(600, 500));
    expect(budget.stopReason()).toBe('token-budget');
  });

  it('ignores the cost ceiling when the tier is free', () => {
    const budget = new Budget(limits({ maxCostUsd: 0 }));
    budget.spendCall(usage(100_000, 100_000, 5));
    expect(budget.stopReason()).not.toBe('cost-budget');
  });

  it('enforces the cost ceiling when one is set', () => {
    const budget = new Budget(limits({ maxCostUsd: 0.01 }));
    budget.spendCall(usage(1_000, 1_000, 0.02));
    expect(budget.stopReason()).toBe('cost-budget');
  });

  it('reports pressure as the fraction of the closest ceiling', () => {
    const budget = new Budget(limits({ maxTotalSteps: 10, maxTokens: 1_000_000 }));
    budget.spendStep();
    budget.spendStep();
    budget.spendStep();
    budget.spendStep();
    budget.spendStep();
    expect(budget.pressure()).toBeCloseTo(0.5, 1);
  });
});

describe('checkTaskStep', () => {
  it('stops a task at its own step ceiling', () => {
    const budget = new Budget(limits());
    expect(checkTaskStep(5, limits({ maxStepsPerTask: 6 }), budget)).toEqual({ stop: false, reason: null });
    expect(checkTaskStep(6, limits({ maxStepsPerTask: 6 }), budget)).toEqual({ stop: true, reason: 'steps' });
  });

  it('stops a task when the whole run is out of budget, and says which', () => {
    const budget = new Budget(limits({ maxTotalSteps: 1 }));
    budget.spendStep();
    expect(checkTaskStep(0, limits({ maxStepsPerTask: 6 }), budget)).toEqual({
      stop: true,
      reason: 'budget',
      detail: 'step-budget',
    });
  });
});

describe('LoopDetector', () => {
  it('flags the third identical call and not the second', () => {
    const detector = new LoopDetector(3);
    expect(detector.observe('web_search', { query: 'x' }).looping).toBe(false);
    expect(detector.observe('web_search', { query: 'x' }).looping).toBe(false);
    expect(detector.observe('web_search', { query: 'x' }).looping).toBe(true);
  });

  it('treats the same arguments in a different key order as the same call', () => {
    const detector = new LoopDetector(2);
    detector.observe('memory_write', { key: 'a', value: 'b' });
    expect(detector.observe('memory_write', { value: 'b', key: 'a' }).looping).toBe(true);
  });

  it('does not confuse different queries', () => {
    const detector = new LoopDetector(2);
    detector.observe('web_search', { query: 'one' });
    expect(detector.observe('web_search', { query: 'two' }).looping).toBe(false);
  });

  it('forgets calls that fall out of the window', () => {
    const detector = new LoopDetector(3, 4);
    detector.observe('t', { a: 1 });
    for (let i = 0; i < 4; i += 1) detector.observe('u', { b: i });
    // The first call has aged out, so a fresh one is not the third.
    expect(detector.observe('t', { a: 1 }).looping).toBe(false);
  });

  it('survives arguments that cannot be serialised', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(signatureOf('t', circular)).toContain('unserialisable');
  });

  it('nudges the model instead of silently retrying', () => {
    expect(LoopDetector.nudge('web_search')).toContain('Do not repeat it');
  });
});

describe('model maths', () => {
  it('prices a call from per-million rates', () => {
    // gpt-oss-120b: $0.15 in / $0.60 out per million.
    const model = { id: 'x', provider: 'groq' as const, label: 'x', tier: 'large' as const, contextWindow: 1, costInPerM: 0.15, costOutPerM: 0.6, structured: true };
    expect(costOf(model, 1_000_000, 1_000_000)).toBeCloseTo(0.75, 6);
    expect(costOf(model, 1_000, 500)).toBeCloseTo(0.00045, 6);
  });

  it('estimates tokens from length', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('a'.repeat(400))).toBe(100);
  });

  it('clamps a limit override to something sane', () => {
    const merged = mergeLimits(LIMIT_TIERS.hosted, { maxStepsPerTask: 9_999, maxParallel: 0, maxCostUsd: 99 });
    expect(merged.maxStepsPerTask).toBe(20);
    expect(merged.maxParallel).toBe(1);
    // A hard ceiling on the ceiling: a typo in a cost field must not authorise $99.
    expect(merged.maxCostUsd).toBe(50);
  });

  it('gives key-holders a strictly larger budget than hosted runs', () => {
    expect(LIMIT_TIERS.byok.maxParallel).toBeGreaterThan(LIMIT_TIERS.hosted.maxParallel);
    expect(LIMIT_TIERS.byok.maxTokens).toBeGreaterThan(LIMIT_TIERS.hosted.maxTokens);
    expect(LIMIT_TIERS.byok.maxTasks).toBeGreaterThan(LIMIT_TIERS.hosted.maxTasks);
  });
});
