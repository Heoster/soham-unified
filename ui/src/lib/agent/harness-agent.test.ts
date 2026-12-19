/**
 * The harness with an agent profile and ambient context attached.
 *
 * The question here is not "does the loop work" — `harness.test.ts` covers that —
 * but whether a profile actually reaches the prompts and the tool gate, and
 * whether the run still finishes when the profile narrows things away. A profile
 * that only changes a label would be theatre, so each assertion reads the prompt
 * the model was given.
 */

import { describe, expect, it } from 'vitest';

import { createAgentRun, type AgentRun } from './harness';
import { LIMIT_TIERS } from './models';
import { Blackboard } from './memory';
import { BOARD12_AGENT, MEDIA_AGENT } from './agents';
import { buildAmbient } from './ambient';
import type {
  AgentEvent,
  AgentLimits,
  ModelCallInput,
  ModelCallOutput,
  ModelCaller,
  ModelSpec,
} from './types';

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

const PLAN = `<plan>{"goal":"Teach the chapter","definitionOfDone":"A worked explanation","tasks":[
  {"title":"Explain","role":"writer","brief":"teach the chapter","group":0}
]}</plan>`;

const AMBIENT = buildAmbient(new Date('2026-12-15T14:05:00Z'), {
  timeZone: 'Asia/Kolkata',
  locale: 'en-IN',
  location: { city: 'Mawana', region: 'Uttar Pradesh', country: 'India', approximate: true, source: 'ip' },
});

interface Script {
  worker?: string[];
  review?: string;
  final?: string;
}

function scriptedModel(script: Script = {}) {
  const inputs: ModelCallInput[] = [];
  const queue = [...(script.worker ?? [])];

  const respond = (text: string, input: ModelCallInput): ModelCallOutput => {
    input.onDelta?.(text);
    return {
      text,
      model: input.model.id,
      provider: 'groq',
      usage: { promptTokens: 300, completionTokens: 150, costUsd: 0 },
      elapsedMs: 1,
    };
  };

  const caller: ModelCaller = async (input: ModelCallInput) => {
    inputs.push(input);
    const system = input.system;
    if (system.includes('Return ONLY a <plan>')) return respond(PLAN, input);
    if (system.includes('reviewing a finished body of work')) return respond(script.review ?? '<final>PASS</final>', input);
    if (input.messages.some(message => message.content.includes('Write the final answer'))) {
      return respond(script.final ?? '<final>Here it is.</final>', input);
    }
    if (system.includes('compress an agent transcript')) return respond('Compacted.', input);
    return respond(queue.shift() ?? '<final>done</final>', input);
  };

  return { caller, inputs };
}

async function drain(run: AgentRun): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const event of run.events) {
    events.push(event);
    if (event.type === 'approval.request') run.approve(event.id, false);
  }
  return events;
}

const ofType = <T extends AgentEvent['type']>(events: AgentEvent[], type: T) =>
  events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type);

describe('a run with a profile', () => {
  it('announces the agent and its reason', async () => {
    const recorder = scriptedModel();
    const run = createAgentRun({
      goal: 'Teach me coordination compounds for class 12',
      callModel: recorder.caller,
      chain,
      limits: limits(),
      agent: BOARD12_AGENT,
      agentReason: 'auto',
      agentMatched: ['class 12'],
    });

    const events = await drain(run);
    const agentEvent = ofType(events, 'agent')[0];
    expect(agentEvent.name).toBe('Class 12 Board Coach');
    expect(agentEvent.reason).toBe('auto');
    expect(agentEvent.matched).toContain('class 12');
  });

  it('names the agent on session.start', async () => {
    const recorder = scriptedModel();
    const run = createAgentRun({
      goal: 'Teach me something',
      callModel: recorder.caller,
      chain,
      limits: limits(),
      agent: BOARD12_AGENT,
    });
    const start = ofType(await drain(run), 'session.start')[0];
    expect(start.agentId).toBe('board12');
  });

  it('puts the voice, the curriculum and the clock in the worker prompt', async () => {
    const recorder = scriptedModel();
    const run = createAgentRun({
      goal: 'Explain wave optics for class 12',
      callModel: recorder.caller,
      chain,
      limits: limits(),
      agent: BOARD12_AGENT,
      ambient: AMBIENT,
    });
    await drain(run);

    const workerPrompt = recorder.inputs.find(input => input.system.includes('You are working as'));
    expect(workerPrompt).toBeDefined();
    expect(workerPrompt!.system).toContain('Class 12 Board Coach');
    expect(workerPrompt!.system).toContain('Tuesday, 15 December 2026');
    expect(workerPrompt!.system).toContain('around Mawana, Uttar Pradesh, India');

    const planPrompt = recorder.inputs.find(input => input.system.includes('Return ONLY a <plan>'));
    expect(planPrompt!.system).toContain('Wave optics');
    expect(planPrompt!.system).toContain('Check before you commit');
  });

  it('refuses a tool the profile does not allow, and says so in the trace', async () => {
    // The Media Desk has no `run_js`, so a researcher-role call to it must bounce.
    const recorder = scriptedModel({
      worker: ['<tool name="run_js">{"code":"return 1"}</tool>', '<final>Could not run code.</final>'],
    });

    const run = createAgentRun({
      goal: 'Build the playlist',
      callModel: recorder.caller,
      chain,
      limits: limits(),
      agent: MEDIA_AGENT,
    });

    const events = await drain(run);
    const toolEnd = ofType(events, 'tool.end')[0];
    expect(toolEnd.ok).toBe(false);
    expect(toolEnd.content).toMatch(/not available|not enabled/);
  });

  it('wires page reading and a clock through to the tools', async () => {
    const recorder = scriptedModel({
      worker: [
        '<tool name="web_read">{"url":"https://example.com/a"}</tool>',
        '<tool name="time_now">{}</tool>',
        '<final>Read it.</final>',
      ],
    });

    const run = createAgentRun({
      goal: 'Read that page and tell me the time',
      callModel: recorder.caller,
      chain,
      limits: limits(),
      agent: BOARD12_AGENT,
      ambient: AMBIENT,
      fetchPage: async url => ({ ok: true, url, title: 'A page', text: 'The body.' }),
      clock: () => AMBIENT,
    });

    const events = await drain(run);
    const ends = ofType(events, 'tool.end');
    expect(ends[0].ok).toBe(true);
    expect(ends[0].content).toContain('The body.');
    expect(ends[1].ok).toBe(true);
    expect(ends[1].content).toContain('15 December 2026');
  });

  it('publishes a media artifact to the trace when the youtube tool runs', async () => {
    const recorder = scriptedModel({
      worker: ['<tool name="youtube">{"action":"play","query":"lofi"}</tool>', '<final>Playing.</final>'],
    });

    const run = createAgentRun({
      goal: 'play some lofi',
      callModel: recorder.caller,
      chain,
      limits: limits(),
      agent: MEDIA_AGENT,
      resolveVideo: async query => ({
        ok: true,
        query,
        best: {
          videoId: 'dQw4w9WgXcQ',
          title: 'Lofi',
          watchUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
          thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
        },
        candidates: [],
      }),
    });

    const events = await drain(run);
    const artifacts = ofType(events, 'artifact.write').map(event => event.artifact);
    expect(artifacts.some(artifact => artifact.kind === 'video')).toBe(true);
  });

  it('still finishes with no ambient context and no capabilities at all', async () => {
    const recorder = scriptedModel();
    const run = createAgentRun({
      goal: 'Say hello',
      callModel: recorder.caller,
      chain,
      limits: limits(),
    });

    const events = await drain(run);
    const final = ofType(events, 'final')[0];
    expect(final.text).toBeTruthy();
    expect(ofType(events, 'agent')[0].reason).toBe('fallback');
    expect(events.at(-1)?.type).toBe('done');
  });

  it('records a board of artifacts created by tools', async () => {
    const board = new Blackboard();
    const recorder = scriptedModel({
      worker: ['<tool name="web_read">{"url":"https://example.com/long"}</tool>', '<final>Done.</final>'],
    });

    const run = createAgentRun({
      goal: 'read the long page',
      callModel: recorder.caller,
      chain,
      limits: limits(),
      board,
      agent: BOARD12_AGENT,
      inlineLimit: 100,
      fetchPage: async url => ({ ok: true, url, title: 'Long', text: 'y'.repeat(500) }),
    });

    await drain(run);
    expect(board.allArtifacts().length).toBeGreaterThan(0);
  });
});
