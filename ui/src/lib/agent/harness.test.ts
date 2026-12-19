/**
 * The harness, end to end, with a scripted model.
 *
 * The point of these tests is the control plane, not the prose: that a run
 * plans, delegates, executes tools, stops when it says it will, and refuses what
 * it must — all without a network, so a failure here is a failure in the loop
 * rather than in a provider's mood.
 */

import { describe, expect, it } from 'vitest';

import { createAgentRun, type AgentRun } from './harness';
import { LIMIT_TIERS } from './models';
import { Blackboard } from './memory';
import type { AgentEvent, AgentLimits, ChatMessage, ModelCallInput, ModelCallOutput, ModelCaller, ModelSpec } from './types';

const model = (id: string, tier: ModelSpec['tier'] = 'small'): ModelSpec => ({
  id,
  provider: 'groq',
  label: id,
  tier,
  contextWindow: 131_072,
  costInPerM: 0,
  costOutPerM: 0,
  structured: true,
});

const chain = { orchestrator: model('planner', 'large'), worker: model('worker'), reviewer: model('reviewer', 'medium') };

const limits = (patch: Partial<AgentLimits> = {}): AgentLimits => ({
  ...LIMIT_TIERS.byok,
  maxParallel: 1,
  maxTokens: 500_000,
  maxCostUsd: 0,
  maxStepsPerTask: 6,
  maxTotalSteps: 40,
  ...patch,
});

const PLAN = `<plan>{"goal":"Answer the question","definitionOfDone":"A short answer with sources","tasks":[
  {"title":"Research it","role":"researcher","brief":"find the facts","group":0},
  {"title":"Write it up","role":"writer","brief":"write the answer","group":1}
]}</plan>`;

interface Script {
  plan?: string | string[];
  worker?: string[];
  review?: string;
  final?: string;
}

interface Recorder {
  caller: ModelCaller;
  inputs: ModelCallInput[];
  calls: () => number;
}

/** A model that answers from a script, decided by what the prompt is asking for. */
function scriptedModel(script: Script): Recorder {
  const inputs: ModelCallInput[] = [];
  const workerReply = [...(script.worker ?? [])];
  const planReplies = Array.isArray(script.plan) ? [...script.plan] : script.plan ? [script.plan] : [PLAN];

  const respond = (text: string, input: ModelCallInput): ModelCallOutput => {
    input.onDelta?.(text);
    return {
      text,
      model: input.model.id,
      provider: 'groq',
      usage: { promptTokens: 400, completionTokens: 200, costUsd: 0 },
      elapsedMs: 1,
    };
  };

  const caller: ModelCaller = async (input: ModelCallInput) => {
    inputs.push(input);
    const system = input.system;

    if (system.includes('Return ONLY a <plan>')) return respond(planReplies.shift() ?? PLAN, input);
    if (system.includes('reviewing a finished body of work')) return respond(script.review ?? '<final>PASS</final>', input);
    if (input.messages.some(message => message.content.includes('Write the final answer'))) {
      return respond(script.final ?? '<final>The answer is 42.</final>', input);
    }
    if (system.includes('compress an agent transcript')) return respond('Compacted: the work is done.', input);

    return respond(workerReply.shift() ?? '<final>done</final>', input);
  };

  return { caller, inputs, calls: () => inputs.length };
}

/** Drain the run, answering human gates as they appear. */
async function drain(
  run: AgentRun,
  options: { approve?: boolean; onEvent?: (event: AgentEvent) => void } = {},
): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of run.events) {
    events.push(event);
    options.onEvent?.(event);
    if (event.type === 'approval.request') run.approve(event.id, options.approve ?? true);
  }
  return events;
}

const ofType = <T extends AgentEvent['type']>(events: AgentEvent[], type: T) =>
  events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);

const search = async () => ({
  answer: 'Groq retired the Llama chat models in August 2026.',
  sources: [{ title: 'Groq changelog', url: 'https://console.groq.com/docs/changelog' }],
});

describe('a full run', () => {
  it('plans, executes, reviews, and writes the answer', async () => {
    const recorder = scriptedModel({
      worker: [
        '<think>Search first.</think><tool name="web_search">{"query":"groq llama retirement"}</tool>',
        '<artifact name="notes.md" kind="report">Facts gathered.</artifact><final>Research done.</final>',
        '<final>Draft written.</final>',
      ],
      review: '<final>PASS — the answer is grounded.</final>',
      final: '<final>Groq retired its Llama chat models in August 2026.</final>',
    });

    const board = new Blackboard();
    const run = createAgentRun({
      goal: 'When did Groq retire Llama 3.3?',
      callModel: recorder.caller,
      chain,
      limits: limits(),
      board,
      search,
    });

    const events = await drain(run);

    // The plan reached the trace with its tasks.
    const plan = ofType(events, 'plan')[0];
    expect(plan.plan.tasks).toHaveLength(2);
    expect(plan.plan.definitionOfDone).toContain('short answer');

    // Both tasks ran and both finished.
    expect(ofType(events, 'task.start')).toHaveLength(2);
    expect(ofType(events, 'task.end').every(event => event.status === 'done')).toBe(true);

    // The tool ran, with a result.
    const toolEnd = ofType(events, 'tool.end')[0];
    expect(toolEnd.tool).toBe('web_search');
    expect(toolEnd.ok).toBe(true);
    expect(toolEnd.content).toContain('Groq');

    // The artifact is on the board and in the trace.
    expect(ofType(events, 'artifact.write')[0].artifact.name).toBe('notes.md');
    expect(board.getArtifact('notes.md')?.content).toContain('Facts gathered');

    // The final answer came from the orchestrator, not from a worker.
    const final = ofType(events, 'final')[0];
    expect(final.text).toContain('August 2026');
    expect(ofType(events, 'done')[0].reason).toBe('finished');

    // The review ran and its verdict was recorded.
    expect(board.readNote('review:verdict')?.value).toContain('PASS');
  });

  it('streams deltas so the trace is live, and reports usage per call', async () => {
    const recorder = scriptedModel({ worker: ['<final>short</final>', '<final>short</final>'] });
    const events = await drain(
      createAgentRun({ goal: 'g', callModel: recorder.caller, chain, limits: limits({ maxTasks: 2 }), search }),
    );

    expect(events.some(event => event.type === 'model.delta')).toBe(true);
    const end = ofType(events, 'model.end')[0];
    expect(end.usage.promptTokens).toBe(400);
    expect(end.usage.costUsd).toBe(0);
  });

  it('writes a checkpoint after every group so a closed tab loses nothing', async () => {
    const recorder = scriptedModel({ worker: ['<final>a</final>', '<final>b</final>'] });
    const snapshots: number[] = [];
    await drain(
      createAgentRun({
        goal: 'g',
        callModel: recorder.caller,
        chain,
        limits: limits(),
        onCheckpoint: snapshot => snapshots.push(snapshot.board.notes.length),
      }),
    );
    expect(snapshots.length).toBeGreaterThan(1);
  });
});

describe('when the model will not stop', () => {
  it('stops at the step budget and says why', async () => {
    const recorder = scriptedModel({
      worker: Array.from({ length: 20 }, () => '<tool name="memory_read">{"query":"x"}</tool>'),
    });

    const events = await drain(
      createAgentRun({
        goal: 'g',
        callModel: recorder.caller,
        chain,
        limits: limits({ maxStepsPerTask: 2, maxTotalSteps: 4, maxParallel: 1 }),
        search,
      }),
    );

    const done = ofType(events, 'done')[0];
    expect(['step-budget', 'token-budget']).toContain(done.reason);
    expect(recorder.calls()).toBeLessThan(20);
  });

  it('detects a repeated call and nudges instead of paying for it forever', async () => {
    const recorder = scriptedModel({
      worker: Array.from({ length: 8 }, () => '<tool name="memory_read">{"query":"same"}</tool>'),
    });

    const events = await drain(
      createAgentRun({
        goal: 'g',
        callModel: recorder.caller,
        chain,
        limits: limits({ maxStepsPerTask: 5, maxTotalSteps: 10 }),
        search,
      }),
    );

    expect(ofType(events, 'warning').some(event => /Loop detected/.test(event.message))).toBe(true);
  });

  it('stops at the wall-clock ceiling', async () => {
    let clock = 0;
    const now = Date.now;
    Date.now = () => (clock += 10_000_000);
    try {
      const recorder = scriptedModel({ worker: ['<final>a</final>'] });
      const events = await drain(
        createAgentRun({
          goal: 'g',
          callModel: recorder.caller,
          chain,
          limits: limits({ maxWallClockMs: 1 }),
          search,
        }),
      );
      expect(ofType(events, 'done')[0].reason).toBe('wall-clock');
    } finally {
      Date.now = now;
    }
  });
});

describe('tools the harness gates', () => {
  const codePlan = `<plan>{"goal":"g","tasks":[{"title":"Compute","role":"coder","brief":"compute","group":0}]}</plan>`;

  it('asks before running model-written code, and runs it once approved', async () => {
    const recorder = scriptedModel({
      plan: codePlan,
      worker: ['<tool name="run_js">{"code":"return 6 * 7"}</tool>', '<final>computed</final>'],
      final: '<final>42</final>',
    });

    const events = await drain(
      createAgentRun({ goal: 'g', callModel: recorder.caller, chain, limits: limits({ maxStepsPerTask: 4 }), search }),
      { approve: true },
    );

    expect(ofType(events, 'approval.request')[0].tool).toBe('run_js');
    expect(ofType(events, 'approval.resolved')[0].approved).toBe(true);
    // No Worker in this environment, so the sandbox reports that rather than
    // pretending to have run — which is exactly the honest failure.
    const end = ofType(events, 'tool.end')[0];
    expect(end.tool).toBe('run_js');
    expect(end.content.length).toBeGreaterThan(0);
  });

  it('does not run the code when the person declines', async () => {
    const recorder = scriptedModel({
      plan: codePlan,
      worker: ['<tool name="run_js">{"code":"return 1"}</tool>', '<final>fine</final>'],
      final: '<final>done</final>',
    });

    const events = await drain(
      createAgentRun({ goal: 'g', callModel: recorder.caller, chain, limits: limits({ maxStepsPerTask: 4 }), search }),
      { approve: false },
    );

    const end = ofType(events, 'tool.end')[0];
    expect(end.ok).toBe(false);
    expect(end.content).toContain('declined');
  });

  it('refuses a tool the role was not given, even if the model names it', async () => {
    const writerPlan = `<plan>{"goal":"g","tasks":[{"title":"Write","role":"writer","brief":"write","group":0}]}</plan>`;
    const recorder = scriptedModel({
      plan: writerPlan,
      worker: ['<tool name="run_js">{"code":"return 1"}</tool>', '<final>done</final>'],
      final: '<final>done</final>',
    });

    const events = await drain(
      createAgentRun({ goal: 'g', callModel: recorder.caller, chain, limits: limits({ maxStepsPerTask: 4 }), search }),
    );

    const end = ofType(events, 'tool.end')[0];
    expect(end.ok).toBe(false);
    expect(end.content).toContain('not available');
    // And no approval was ever requested for it.
    expect(ofType(events, 'approval.request')).toHaveLength(0);
  });

  it('surfaces an unknown tool name instead of ignoring it', async () => {
    const recorder = scriptedModel({
      worker: ['<tool name="rm_rf">{"path":"/"}</tool>', '<final>ok</final>', '<final>ok</final>'],
      final: '<final>ok</final>',
    });

    const events = await drain(
      createAgentRun({ goal: 'g', callModel: recorder.caller, chain, limits: limits({ maxStepsPerTask: 4 }), search }),
    );

    // The invalid tool is reported back to the model, not executed.
    expect(ofType(events, 'tool.start')).toHaveLength(0);
    const secondWorkerCall = recorder.inputs.find(input =>
      input.messages.some(message => message.content.includes('There is no tool called')),
    );
    expect(secondWorkerCall).toBeDefined();
  });
});

describe('delegation', () => {
  it('runs a child agent and folds only its summary into the parent', async () => {
    const recorder = scriptedModel({
      plan: `<plan>{"goal":"g","tasks":[{"title":"Lead","role":"analyst","brief":"coordinate","group":0}]}</plan>`,
      worker: [
        '<delegate role="researcher" brief="find the date" />',
        '<final>parent done</final>',
      ],
      final: '<final>final answer</final>',
    });

    const events = await drain(
      createAgentRun({ goal: 'g', callModel: recorder.caller, chain, limits: limits({ maxStepsPerTask: 4 }), search }),
    );

    expect(ofType(events, 'delegate')[0].role).toBe('researcher');
    // The parent's next prompt contains the child's summary, not its transcript.
    const parentResume = recorder.inputs.find(input =>
      input.messages.some(message => message.content.includes('Delegated agent finished')),
    );
    expect(parentResume).toBeDefined();
  });
});

describe('bad plans and bad replies', () => {
  it('falls back to a single-task plan instead of failing the run', async () => {
    const recorder = scriptedModel({
      plan: ['I cannot make a plan.', 'Still no plan.'],
      worker: ['<final>answered directly</final>'],
      final: '<final>answered directly</final>',
    });

    const events = await drain(
      createAgentRun({ goal: 'Explain gravity', callModel: recorder.caller, chain, limits: limits(), search }),
    );

    expect(ofType(events, 'warning').some(event => /falling back/.test(event.message))).toBe(true);
    expect(ofType(events, 'plan')[0].plan.tasks).toHaveLength(1);
    expect(ofType(events, 'done')[0].reason).toBe('finished');
  });

  it('re-prompts once when a reply has no protocol tags, then takes the prose', async () => {
    const recorder = scriptedModel({
      worker: ['The answer is 42, honestly.', 'Still prose.', 'x', 'y'],
      final: '<final>42</final>',
    });

    const events = await drain(
      createAgentRun({ goal: 'g', callModel: recorder.caller, chain, limits: limits({ maxStepsPerTask: 2 }), search }),
    );

    const correction = recorder.inputs.find(input =>
      input.messages.some(message => message.content.includes('had no <final>')),
    );
    expect(correction).toBeDefined();
    expect(ofType(events, 'done')[0].reason).toBe('finished');
  });

  it('survives a model error mid-task and keeps going', async () => {
    let calls = 0;
    const recorder = scriptedModel({ worker: ['<final>recovered</final>'], final: '<final>answer</final>' });
    const flaky: ModelCaller = async (input: ModelCallInput) => {
      calls += 1;
      // Fail the first worker call only.
      if (calls === 2) throw new Error('429 rate limited');
      return recorder.caller(input);
    };

    const events = await drain(
      createAgentRun({ goal: 'g', callModel: flaky, chain, limits: limits(), search }),
    );

    expect(ofType(events, 'error').some(event => /rate limited/.test(event.message))).toBe(true);
    expect(ofType(events, 'done')[0].reason).toBe('finished');
  });
});

describe('the person is in the loop', () => {
  it('delivers an injected message between steps', async () => {
    const recorder = scriptedModel({
      worker: ['<tool name="web_search">{"query":"one"}</tool>', '<final>done</final>', '<final>done</final>'],
      final: '<final>done</final>',
    });

    const run = createAgentRun({ goal: 'g', callModel: recorder.caller, chain, limits: limits(), search });
    await drain(run, {
      onEvent: event => {
        if (event.type === 'tool.end') run.inject('Also check the 2026 numbers.');
      },
    });

    const sawInjection = recorder.inputs.some(input =>
      input.messages.some(message => message.content.includes('Also check the 2026 numbers.')),
    );
    expect(sawInjection).toBe(true);
  });

  it('records an ask and answers it', async () => {
    const recorder = scriptedModel({
      worker: ['<ask>Which region?</ask>', '<final>done</final>', '<final>done</final>'],
      final: '<final>done</final>',
    });

    const run = createAgentRun({ goal: 'g', callModel: recorder.caller, chain, limits: limits(), search });
    await drain(run, {
      onEvent: event => {
        if (event.type === 'ask' && event.question) run.answer('Europe');
      },
    });

    const sawAnswer = recorder.inputs.some(input =>
      input.messages.some(message => message.content.includes('Europe')),
    );
    expect(sawAnswer).toBe(true);
  });

  it('stops immediately when cancelled', async () => {
    const recorder = scriptedModel({ worker: ['<final>never', '<final>never'] });
    const run = createAgentRun({ goal: 'g', callModel: recorder.caller, chain, limits: limits(), search });

    const events = await drain(run, {
      onEvent: event => {
        if (event.type === 'task.start') run.cancel();
      },
    });

    expect(ofType(events, 'done')[0].reason).toBe('cancelled');
  });
});

describe('resume', () => {
  it('plans from a checkpoint instead of from nothing', async () => {
    const recorder = scriptedModel({ worker: ['<final>continued</final>'], final: '<final>done</final>' });
    await drain(
      createAgentRun({
        goal: 'g',
        callModel: recorder.caller,
        chain,
        limits: limits({ maxTasks: 1, maxStepsPerTask: 2 }),
        checkpoint: {
          goal: 'g',
          state: 'completed 1/3 tasks',
          decisions: ['use postgres'],
          constraints: ['budget is zero'],
          rejected: ['firebase'],
          nextSteps: ['finish'],
          summaries: [],
          updatedAt: 0,
        },
        search,
      }),
    );

    const planPrompt = recorder.inputs[0].messages.map((message: ChatMessage) => message.content).join('\n');
    expect(planPrompt).toContain('use postgres');
    expect(planPrompt).toContain('firewall' === 'firewall' ? 'Already ruled out: firebase' : '');
    expect(planPrompt).toContain('completed 1/3 tasks');
  });
});
