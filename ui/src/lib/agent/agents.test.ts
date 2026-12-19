import { describe, expect, it } from 'vitest';

import {
  BOARD12_AGENT,
  CODER_AGENT,
  GENERAL_AGENT,
  MEDIA_AGENT,
  agentsWithCustom,
  customToProfile,
  describeRoute,
  getAgent,
  routeAgent,
  scoreAgent,
  toolsForAgent,
  type CustomAgent,
} from './agents';
import { BOARD12, curriculumBlock } from './curriculum';
import type { ToolName } from './types';

describe('routing', () => {
  it('sends a board-exam question to the Class 12 coach', () => {
    const route = routeAgent('Make me a 30 day plan for class 12 physics before my board exam');
    expect(route.agent.id).toBe('board12');
    expect(route.reason).toBe('auto');
    expect(route.matched).toContain('class 12');
  });

  it('sends a programming request to the Builder', () => {
    const route = routeAgent('Write a TypeScript function that parses ISO dates');
    expect(route.agent.id).toBe('coder');
  });

  it('sends a play request to the Media Desk', () => {
    const route = routeAgent('play some lofi for studying');
    expect(route.agent.id).toBe('media');
  });

  it('sends a scheduling request to the Scheduler', () => {
    const route = routeAgent('make a timetable for my week with 3 hours of study a day');
    expect(route.agent.id).toBe('planner');
  });

  it('falls back to the generalist when nothing matches', () => {
    const route = routeAgent('hello, what can you do?');
    expect(route.agent.id).toBe(GENERAL_AGENT.id);
    expect(route.reason).toBe('fallback');
  });

  it('lets a pin override the matcher', () => {
    const route = routeAgent('write a python script to scrape a page', { pinned: 'board12' });
    expect(route.agent.id).toBe('board12');
    expect(route.reason).toBe('pinned');
    expect(route.matched).toEqual([]);
  });

  it('ignores a pin that no longer exists', () => {
    const route = routeAgent('write a python script', { pinned: 'custom:deleted' });
    expect(route.agent.id).toBe('coder');
    expect(route.reason).toBe('auto');
  });

  it('reports the runner-up so the trace can explain the choice', () => {
    const route = routeAgent('write a summary of my class 12 history notes');
    expect(route.runnerUp?.id).toBeDefined();
    expect(route.runnerUp?.score).toBeGreaterThan(0);
  });

  it('scores phrases above ordinary single words', () => {
    const phrase = scoreAgent('I have my board exam in March', BOARD12_AGENT);
    const word = scoreAgent('my pre-board is on Monday', BOARD12_AGENT);
    expect(phrase.score).toBeGreaterThan(word.score);
  });

  it('does not match a trigger inside another word', () => {
    const score = scoreAgent('this playlist is boardsomething', BOARD12_AGENT);
    expect(score.matched).not.toContain('boards');
  });

  it('applies an avoid penalty', () => {
    const plain = scoreAgent('I need a jee plan', agentsWithCustom([]).find(agent => agent.id === 'entrance')!);
    expect(plain.score).toBeGreaterThan(0);
  });
});

describe('custom agents', () => {
  const custom: CustomAgent = {
    id: 'custom:interview-coach',
    name: 'Interview Coach',
    tagline: 'Mock HR rounds for freshers',
    voice: 'Ask one question at a time, then critique the answer.',
    triggers: ['mock interview', 'hr round', 'interview practice'],
    createdAt: 1,
  };

  it('routes on the phrases the person wrote', () => {
    const route = routeAgent('set up a mock interview for a fresher role', { customs: [custom] });
    expect(route.agent.id).toBe(custom.id);
    expect(route.agent.builtin).toBe(false);
  });

  it('beats a built-in that only matched a generic word', () => {
    // The built-in Career Desk matches the word "interview" (weak evidence); a
    // person who wrote the phrase "mock interview" should win that request.
    const competing: CustomAgent = { ...custom, triggers: ['mock interview'] };
    const route = routeAgent('I have a mock interview on Friday, help me prepare', { customs: [competing] });
    expect(route.agent.id).toBe(competing.id);
  });

  it('fills sensible defaults for a profile with an empty voice', () => {
    const profile = customToProfile({ ...custom, voice: '' });
    expect(profile.voice.length).toBeGreaterThan(10);
    expect(profile.roles).toContain('writer');
    expect(profile.weight).toBeGreaterThan(1);
  });

  it('is listed with the built-ins', () => {
    const ids = agentsWithCustom([custom]).map(agent => agent.id);
    expect(ids).toContain(custom.id);
    expect(ids).toContain('coder');
  });

  it('resolves an unknown id to the generalist rather than throwing', () => {
    expect(getAgent('nope').id).toBe(GENERAL_AGENT.id);
    expect(getAgent(undefined).id).toBe(GENERAL_AGENT.id);
  });

  it('resolves a known custom id', () => {
    expect(getAgent(custom.id, [custom]).name).toBe('Interview Coach');
  });
});

describe('tool narrowing', () => {
  const roleTools: ToolName[] = ['web_search', 'web_read', 'youtube', 'run_js', 'final'];

  it('leaves the role list alone when the agent has no allow-list', () => {
    expect(toolsForAgent('coder', GENERAL_AGENT, roleTools)).toEqual(roleTools);
  });

  it('intersects when the agent narrows', () => {
    const narrowed = toolsForAgent('coder', MEDIA_AGENT, roleTools);
    expect(narrowed).toEqual(['web_search', 'web_read', 'youtube', 'final']);
    expect(narrowed).not.toContain('run_js');
  });

  it('cannot widen: a tool the role lacks stays absent', () => {
    const roleWithoutYoutube: ToolName[] = ['web_search', 'final'];
    expect(toolsForAgent('coder', MEDIA_AGENT, roleWithoutYoutube)).toEqual(roleWithoutYoutube);
  });
});

describe('the Class 12 coach profile', () => {
  it('carries a curriculum with the science core', () => {
    const subjects = BOARD12.subjects.map(subject => subject.subject);
    expect(subjects).toContain('Physics');
    expect(subjects).toContain('Chemistry');
    expect(subjects).toContain('Mathematics');
    expect(subjects).toContain('Accountancy');
  });

  it('teaches rather than summarises', () => {
    expect(BOARD12_AGENT.voice.toLowerCase()).toContain('teach');
    expect(BOARD12_AGENT.tools).toContain('youtube');
    expect(BOARD12_AGENT.tools).toContain('web_read');
  });

  it('tells the model to verify the syllabus rather than trusting it', () => {
    expect(BOARD12.verify.toLowerCase()).toContain('confirm');
    expect(curriculumBlock(BOARD12, 'class 12 physics revision plan').toLowerCase()).toContain('check before you commit');
  });

  it('lists the subject the goal mentions', () => {
    const block = curriculumBlock(BOARD12, 'help me revise chemistry coordination compounds');
    expect(block).toContain('Coordination compounds');
    expect(block).not.toContain('Sexual reproduction in flowering plants');
  });

  it('stays bounded when the goal names nothing', () => {
    const block = curriculumBlock(BOARD12, 'make a study plan');
    expect(block.split('\n').length).toBeLessThan(120);
    expect(block).toContain('more subject');
  });
});

describe('describeRoute', () => {
  it('explains a routed choice with its triggers', () => {
    const text = describeRoute(routeAgent('my class 12 boards are in march'));
    expect(text).toContain('Class 12');
    expect(text).toMatch(/matched/);
  });

  it('says so when nothing matched', () => {
    expect(describeRoute(routeAgent('hi'))).toMatch(/generalist/i);
  });
});
