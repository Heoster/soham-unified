/**
 * Persistence: a session must survive a closed tab, and a full disk must not
 * take the page down with it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_CUSTOM_AGENTS,
  MAX_SESSIONS,
  clearAllSessions,
  deleteSession,
  exportSession,
  importSession,
  listSessions,
  loadConfig,
  loadCustomAgents,
  loadStore,
  sanitizeCustomAgents,
  saveCustomAgents,
  renderTraceMarkdown,
  saveConfig,
  saveSession,
  trimEvents,
} from './storage';
import type { AgentEvent, PersistedSession } from './types';

/** A localStorage that can be told to fail, which is the interesting case. */
function installStorage(options: { throwOnWrite?: boolean } = {}) {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (options.throwOnWrite) throw new Error('QuotaExceededError');
      store.set(key, value);
    },
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
  vi.stubGlobal('localStorage', localStorage);
  return { store, localStorage };
}

const session = (patch: Partial<PersistedSession> = {}): PersistedSession => ({
  id: 's1',
  title: 'A run',
  createdAt: 1,
  updatedAt: 1,
  goal: 'do the thing',
  tier: 'byok',
  status: 'done',
  events: [{ type: 'session.start', at: 1, goal: 'g', tier: 'byok', models: { orchestrator: 'a', worker: 'b', reviewer: 'c' } }],
  plan: null,
  checkpoint: null,
  artifactIds: [],
  budget: { steps: 3, tokens: 1_200, costUsd: 0.004, elapsedMs: 5_000, calls: 4 },
  ...patch,
});

beforeEach(() => installStorage());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('session storage', () => {
  it('round-trips a session', () => {
    saveSession(session());
    const loaded = listSessions();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].goal).toBe('do the thing');
    expect(loaded[0].budget.tokens).toBe(1_200);
  });

  it('upserts by id rather than duplicating', () => {
    saveSession(session());
    saveSession(session({ title: 'Renamed', updatedAt: 2 }));
    expect(listSessions()).toHaveLength(1);
    expect(listSessions()[0].title).toBe('Renamed');
  });

  it('drops delta events: they are for the screen, not for storage', () => {
    const delta: AgentEvent = { type: 'model.delta', at: 2, text: 'x'.repeat(5_000) };
    const trimmed = trimEvents([...session().events, delta]);
    expect(trimmed.some(event => event.type === 'model.delta')).toBe(false);
  });

  it('keeps the newest sessions and forgets the rest', () => {
    for (let index = 0; index < MAX_SESSIONS + 5; index += 1) {
      saveSession(session({ id: `s${index}`, updatedAt: index }));
    }
    const loaded = listSessions();
    expect(loaded).toHaveLength(MAX_SESSIONS);
    expect(loaded[0].id).toBe(`s${MAX_SESSIONS + 4}`);
  });

  it('deletes one session without touching the others', () => {
    saveSession(session({ id: 'a' }));
    saveSession(session({ id: 'b' }));
    deleteSession('a');
    expect(listSessions().map(item => item.id)).toEqual(['b']);
  });

  it('returns an empty store when the saved data is from another shape', () => {
    localStorage.setItem('soham.agent.sessions.v1', JSON.stringify({ version: 99, sessions: [{}] }));
    expect(loadStore().sessions).toEqual([]);
  });

  it('returns an empty store when the saved data is corrupt', () => {
    localStorage.setItem('soham.agent.sessions.v1', 'not json');
    expect(loadStore().sessions).toEqual([]);
  });

  it('survives storage that refuses to write, and says so', () => {
    installStorage({ throwOnWrite: true });
    expect(saveSession(session())).toBe(false);
    // The read path still works: no exception escapes to the page.
    expect(listSessions()).toEqual([]);
  });

  it('clears everything on request', () => {
    saveSession(session());
    clearAllSessions();
    expect(listSessions()).toEqual([]);
  });
});

describe('export and import', () => {
  it('round-trips through JSON', () => {
    const json = exportSession(session());
    const imported = importSession(json);
    expect(imported?.goal).toBe('do the thing');
    expect(imported?.events).toHaveLength(1);
  });

  it('refuses anything that is not a session', () => {
    expect(importSession('{}')).toBeNull();
    expect(importSession('not json')).toBeNull();
    expect(importSession(JSON.stringify({ session: { id: 1 } }))).toBeNull();
  });

  it('normalises a hand-edited session so the UI cannot crash on it', () => {
    const imported = importSession(
      JSON.stringify({
        session: { id: 'x', events: [], status: 'running', title: undefined, budget: undefined },
      }),
    );
    expect(imported).not.toBeNull();
    expect(imported!.title).toBe('Imported session');
    // A session that was "running" when it was exported is not running here.
    expect(imported!.status).toBe('stopped');
    expect(imported!.budget.steps).toBe(0);
  });
});

describe('config', () => {
  it('round-trips model choices and limits', () => {
    saveConfig({ worker: 'openai/gpt-oss-20b', limits: { maxStepsPerTask: 9 }, stepMode: true });
    const loaded = loadConfig();
    expect(loaded.worker).toBe('openai/gpt-oss-20b');
    expect(loaded.limits?.maxStepsPerTask).toBe(9);
    expect(loaded.stepMode).toBe(true);
  });

  it('returns an empty config when storage is unreadable', () => {
    localStorage.setItem('soham.agent.config.v1', '{{{');
    expect(loadConfig()).toEqual({});
  });
});

describe('renderTraceMarkdown', () => {
  it('includes the plan, tool calls, warnings and the answer', () => {
    const markdown = renderTraceMarkdown(
      session({
        events: [
          {
            type: 'plan',
            at: 1,
            plan: { goal: 'g', definitionOfDone: 'd', tasks: [{ id: 't1', title: 'Research', role: 'researcher', brief: 'b', group: 0, status: 'done' }] },
          },
          { type: 'tool.start', at: 2, tool: 'web_search', input: { query: 'x' } },
          { type: 'tool.end', at: 3, tool: 'web_search', ok: true, content: 'results', elapsedMs: 12 },
          { type: 'warning', at: 4, message: 'careful' },
          { type: 'final', at: 5, text: 'the answer', artifactIds: [] },
          { type: 'done', at: 6, reason: 'finished', budget: { steps: 1, tokens: 2, costUsd: 0, elapsedMs: 1, calls: 1 } },
        ],
      }),
    );

    expect(markdown).toContain('## Plan');
    expect(markdown).toContain('Research');
    expect(markdown).toContain('web_search');
    expect(markdown).toContain('careful');
    expect(markdown).toContain('the answer');
    expect(markdown).toContain('Ended: finished');
  });
});

describe('custom agents on the device', () => {
  beforeEach(() => {
    globalThis.localStorage?.clear();
  });

  it('round-trips a profile', () => {
    saveCustomAgents([
      {
        id: 'custom:coach',
        name: 'Coach',
        tagline: 'Mock rounds',
        voice: 'Ask one question at a time.',
        triggers: ['mock interview'],
        createdAt: 1,
      },
    ]);
    const loaded = loadCustomAgents();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].name).toBe('Coach');
  });

  it('repairs a profile with no id or a bad id', () => {
    const agents = sanitizeCustomAgents([
      { name: 'No Id', triggers: ['x'] },
      { id: 'not-prefixed', name: 'Bad id' },
      { name: '   ', triggers: ['x'] },
    ]);
    expect(agents.map(agent => agent.id)).toEqual(['custom:no-id', 'custom:not-prefixed']);
  });

  it('drops duplicates and caps the shelf', () => {
    const many = Array.from({ length: MAX_CUSTOM_AGENTS + 5 }, (_, index) => ({
      id: `custom:agent-${index}`,
      name: `Agent ${index}`,
    }));
    expect(sanitizeCustomAgents([...many, ...many]).length).toBeLessThanOrEqual(MAX_CUSTOM_AGENTS);
  });

  it('survives junk in storage', () => {
    localStorage.setItem('soham.agent.agents.v1', '{not json');
    expect(loadCustomAgents()).toEqual([]);
    localStorage.setItem('soham.agent.agents.v1', '{"a":1}');
    expect(loadCustomAgents()).toEqual([]);
  });

  it('keeps the pinned agent and routing flag in config', () => {
    saveConfig({ agentId: 'board12', autoRoute: false });
    expect(loadConfig()).toMatchObject({ agentId: 'board12', autoRoute: false });
  });
});
