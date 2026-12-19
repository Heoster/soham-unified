/**
 * The protocol is the trust boundary: if the parser is wrong, the harness runs
 * the wrong thing. These tests are about what the model actually writes — fences,
 * prose around tags, self-closing delegation, missing JSON — not the happy path.
 */

import { describe, expect, it } from 'vitest';

import { parseActions, parseJsonLoose, parsePlan, protocolPrompt, normaliseRole } from './protocol';

describe('parseJsonLoose', () => {
  it('reads fenced JSON', () => {
    expect(parseJsonLoose('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('reads JSON surrounded by prose', () => {
    expect(parseJsonLoose('Sure, here it is: {"query":"x"} — good luck')).toEqual({ query: 'x' });
  });

  it('repairs a trailing comma and unquoted keys', () => {
    expect(parseJsonLoose('{query: "x",}')).toEqual({ query: 'x' });
  });

  it('returns null rather than throwing on nonsense', () => {
    expect(parseJsonLoose('no json here')).toBeNull();
    expect(parseJsonLoose('')).toBeNull();
  });
});

describe('parseActions', () => {
  it('reads a think block and a tool call in order', () => {
    const actions = parseActions(
      '<think>I should look this up.</think>\n<tool name="web_search">{"query":"gpt-oss retirement"}</tool>',
    );

    expect(actions.map(action => action.kind)).toEqual(['think', 'tool']);
    expect(actions[0]).toMatchObject({ kind: 'think', text: 'I should look this up.' });
    expect(actions[1]).toMatchObject({ kind: 'tool', tool: 'web_search', input: { query: 'gpt-oss retirement' } });
  });

  it('reads multi-line pretty-printed tool JSON', () => {
    const actions = parseActions(
      '<tool name="memory_write">\n{\n  "key": "decision:db",\n  "value": "postgres"\n}\n</tool>',
    );
    expect(actions[0]).toMatchObject({ kind: 'tool', tool: 'memory_write', input: { key: 'decision:db', value: 'postgres' } });
  });

  it('refuses a tool that is not in the registry', () => {
    const actions = parseActions('<tool name="delete_everything">{"x":1}</tool>');
    expect(actions[0].kind).toBe('tool');
    // Surfaced as an invalid tool, never silently executed.
    expect((actions[0] as { input: Record<string, unknown> }).input.__invalidTool).toBe('delete_everything');
  });

  it('reads an artifact with attributes and preserves its body exactly', () => {
    const code = 'export function add(a: number, b: number) {\n  return a + b;\n}\n';
    const actions = parseActions(`<artifact name="add.ts" kind="code" language="ts">\n${code}</artifact>`);

    expect(actions[0]).toMatchObject({
      kind: 'artifact',
      name: 'add.ts',
      artifactKind: 'code',
      language: 'ts',
      content: code,
    });
  });

  it('reads self-closing and paired delegation', () => {
    const selfClosing = parseActions('<delegate role="researcher" brief="find pricing" />');
    expect(selfClosing[0]).toMatchObject({ kind: 'delegate', role: 'researcher', brief: 'find pricing' });

    const paired = parseActions('<delegate role="coder">write the parser</delegate>');
    expect(paired[0]).toMatchObject({ kind: 'delegate', role: 'coder', brief: 'write the parser' });
  });

  it('reads final and answer as the same thing', () => {
    expect(parseActions('<final>done</final>')[0]).toMatchObject({ kind: 'final', text: 'done' });
    expect(parseActions('<answer>done</answer>')[0]).toMatchObject({ kind: 'final', text: 'done' });
  });

  it('returns nothing for a reply with no tags', () => {
    expect(parseActions('I think the answer is 42.')).toEqual([]);
  });

  it('only reads a plan when it is allowed to', () => {
    const reply = '<plan>{"goal":"g","tasks":[{"title":"a","role":"researcher","brief":"b"}]}</plan>';
    expect(parseActions(reply, { allowPlan: false }).some(action => action.kind === 'plan')).toBe(false);
    expect(parseActions(reply, { allowPlan: true })[0].kind).toBe('plan');
  });
});

describe('parsePlan', () => {
  it('caps tasks and normalises roles', () => {
    const plan = parsePlan(
      JSON.stringify({
        goal: 'ship it',
        definitionOfDone: 'tests pass',
        tasks: [
          { title: 'a', role: 'planner', brief: 'plan it', group: 0 },
          { title: 'b', role: 'engineer', brief: 'build it', group: 1 },
          { title: 'c', role: 'researcher', brief: 'check it', group: 1 },
          { title: 'd', role: 'analyst', brief: 'extra', group: 2 },
        ],
      }),
      { maxTasks: 3 },
    );

    expect(plan).not.toBeNull();
    expect(plan!.tasks).toHaveLength(3);
    expect(plan!.tasks[0].role).toBe('orchestrator');
    expect(plan!.tasks[1].role).toBe('coder');
    expect(plan!.tasks.map(task => task.id)).toEqual(['t1', 't2', 't3']);
    expect(plan!.definitionOfDone).toBe('tests pass');
  });

  it('gives an ungrouped task its own group so it cannot run in parallel', () => {
    const plan = parsePlan('{"goal":"g","tasks":[{"title":"a"},{"title":"b"}]}', { maxTasks: 5 });
    expect(plan!.tasks.map(task => task.group)).toEqual([0, 1]);
  });

  it('rejects a plan with no tasks', () => {
    expect(parsePlan('{"goal":"g","tasks":[]}', { maxTasks: 5 })).toBeNull();
    expect(parsePlan('not json', { maxTasks: 5 })).toBeNull();
  });
});

describe('normaliseRole', () => {
  it('maps the words models actually use', () => {
    expect(normaliseRole('Research')).toBe('researcher');
    expect(normaliseRole('engineer')).toBe('coder');
    expect(normaliseRole('reviewer')).toBe('reviewer');
    expect(normaliseRole('wizard')).toBe('analyst');
  });
});

describe('protocolPrompt', () => {
  it('lists the tools and the closing tag', () => {
    const prompt = protocolPrompt({
      tools: [{ name: 'web_search', signature: '{"query":"x"}', description: 'search' }],
      allowDelegate: true,
    });

    expect(prompt).toContain('web_search');
    expect(prompt).toContain('<final>');
    expect(prompt).toContain('<delegate');
    expect(prompt).toContain('One tool call per turn');
  });

  it('omits delegation when it is not allowed', () => {
    const prompt = protocolPrompt({ tools: [], allowDelegate: false });
    expect(prompt).not.toContain('<delegate');
  });
});
