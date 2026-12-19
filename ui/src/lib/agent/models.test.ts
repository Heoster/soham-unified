/**
 * Catalogue, keys, chains.
 *
 * The chain rules are the ones that cost real money if they are wrong: a worker
 * that silently upgrades itself to the most expensive model, or a plan that
 * silently downgrades to a model that cannot follow the protocol.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HOSTED_MODEL,
  MODEL_CATALOG,
  availableProviders,
  buildModelChain,
  fallbackChainFor,
  findModel,
  maskKey,
  mergeLimits,
  modelsFor,
  readKeys,
  tierFor,
  writeKeys,
  clearKeys,
  LIMIT_TIERS,
} from './models';

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('keys', () => {
  it('round-trips provider keys on the device', () => {
    writeKeys({ groq: 'gsk_abc', google: 'AIza-123' });
    expect(readKeys()).toEqual({ groq: 'gsk_abc', google: 'AIza-123' });
  });

  it('ignores empty entries rather than storing blank keys', () => {
    writeKeys({ groq: '  ', google: 'AIza' });
    expect(readKeys()).toEqual({ google: 'AIza' });
  });

  it('never throws on unreadable storage', () => {
    localStorage.setItem('soham.agent.keys.v1', '[[[');
    expect(readKeys()).toEqual({});
  });

  it('lists only the providers that have a key', () => {
    expect(availableProviders({})).toEqual([]);
    expect(availableProviders({ groq: 'a', openrouter: 'b' })).toEqual(['groq', 'openrouter']);
  });

  it('masks a key so it can be recognised but not used', () => {
    const masked = maskKey('gsk_1234567890abcdef');
    expect(masked).toContain('gsk_1');
    expect(masked).toContain('cdef');
    expect(masked).not.toContain('234567890');
    expect(maskKey(undefined)).toBe('');
    expect(maskKey('short')).toBe('•••••');
  });

  it('clears every key at once', () => {
    writeKeys({ groq: 'a' });
    clearKeys();
    expect(readKeys()).toEqual({});
  });

  it('reports the tier from the keys that exist', () => {
    expect(tierFor({})).toBe('hosted');
    expect(tierFor({ google: 'x' })).toBe('byok');
  });
});

describe('catalogue', () => {
  it('has unique ids and sane numbers', () => {
    const ids = MODEL_CATALOG.map(model => model.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const model of MODEL_CATALOG) {
      expect(model.contextWindow).toBeGreaterThan(1_000);
      expect(model.costInPerM).toBeGreaterThanOrEqual(0);
      expect(model.costOutPerM).toBeGreaterThanOrEqual(0);
    }
  });

  it('filters by provider and finds by id', () => {
    expect(modelsFor('groq').every(model => model.provider === 'groq')).toBe(true);
    expect(findModel('openai/gpt-oss-20b')?.provider).toBe('groq');
    expect(findModel('nope')).toBeUndefined();
  });
});

describe('buildModelChain', () => {
  it('uses the hosted router when there are no keys', () => {
    const chain = buildModelChain({});
    expect(chain.orchestrator.id).toBe(HOSTED_MODEL.id);
    expect(chain.worker.id).toBe(HOSTED_MODEL.id);
    expect(chain.reviewer.id).toBe(HOSTED_MODEL.id);
  });

  it('prefers a long-context model for planning and a cheap one for work', () => {
    const chain = buildModelChain({ google: 'k', groq: 'k' });
    expect(chain.orchestrator.provider).toBe('google');
    expect(chain.orchestrator.tier).toBe('large');
    expect(chain.worker.tier).toBe('small');
  });

  it('never picks a model whose provider has no key', () => {
    const chain = buildModelChain({ groq: 'k' }, { orchestrator: 'gemini-3.8-flash' });
    // The requested Google model is ignored, because there is no Google key.
    expect(chain.orchestrator.provider).toBe('groq');
  });

  it('honours an override that the person can actually run', () => {
    const chain = buildModelChain({ groq: 'k' }, { worker: 'qwen/qwen3.8-27b' });
    expect(chain.worker.id).toBe('qwen/qwen3.8-27b');
  });

  it('ignores an override for a model that no longer exists', () => {
    const chain = buildModelChain({ groq: 'k' }, { worker: 'llama-3.1-8b-instant' });
    expect(chain.worker.id).not.toBe('llama-3.1-8b-instant');
  });
});

describe('fallbackChainFor', () => {
  it('starts with the chosen model', () => {
    const keys = { groq: 'k', google: 'k' };
    const chain = buildModelChain(keys);
    expect(fallbackChainFor('orchestrator', chain, keys)[0].id).toBe(chain.orchestrator.id);
  });

  it('never offers a large model to a worker', () => {
    const keys = { groq: 'k', google: 'k', openrouter: 'k' };
    const chain = buildModelChain(keys);
    const workers = fallbackChainFor('worker', chain, keys).slice(1);
    expect(workers.every(model => model.tier !== 'large')).toBe(true);
  });

  it('only contains models the person has a key for', () => {
    const keys = { groq: 'k' };
    const chain = buildModelChain(keys);
    expect(fallbackChainFor('orchestrator', chain, keys).every(model => model.provider === 'groq' || model.provider === 'soham')).toBe(true);
  });
});

describe('limits', () => {
  it('never lets an override exceed the hard ceiling on cost', () => {
    expect(mergeLimits(LIMIT_TIERS.byok, { maxCostUsd: 1_000 }).maxCostUsd).toBe(50);
  });

  it('keeps hosted runs cheaper than keyed runs by default', () => {
    expect(LIMIT_TIERS.hosted.maxCostUsd).toBe(0);
    expect(LIMIT_TIERS.byok.maxCostUsd).toBeGreaterThan(0);
  });
});
