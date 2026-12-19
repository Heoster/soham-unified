/**
 * Role prompts and skills, with progressive disclosure.
 *
 * ── Two different things in one file, on purpose ───────────────────────────
 *
 * A **role prompt** is who the agent is for the length of one task: its
 * standard of quality, its output format, what it must not do. It is short,
 * always loaded, and different per role.
 *
 * A **skill** is a body of know-how — how to write a good research brief, how to
 * review code, how to structure a report — that is only useful when the task
 * calls for it. Loading every skill into every prompt is how a harness ends up
 * spending a fifth of its context on instructions for work nobody is doing.
 *
 * So the prompt carries a menu: name plus one line. The agent asks for a body
 * with `read_skill` when it needs one. That is progressive disclosure, and the
 * payoff is that adding skills does not grow the baseline prompt.
 */

import type { AgentRole } from './types';

export interface Skill {
  name: string;
  /** One line. This is all that is loaded by default. */
  description: string;
  /** The body, loaded only on request. */
  body: string;
  /** Roles that may see this skill on their menu. */
  roles: readonly AgentRole[];
}

export const SKILLS: readonly Skill[] = [
  {
    name: 'research-brief',
    description: 'How to turn a fuzzy question into searchable queries and a cited brief.',
    roles: ['researcher', 'analyst', 'orchestrator'],
    body: [
      'Write 2–4 queries, not one. A good set covers the definition, the current state, and the',
      'counter-case. Search in the language the best sources are likely written in.',
      '',
      'When reading results:',
      '  • Prefer primary sources (docs, filings, papers) over summaries of them.',
      '  • Note the date of every claim you keep. "Current" without a date is a guess.',
      '  • Record contrarians. A brief with one view is a press release.',
      '  • Copy figures exactly, with their unit and year. Never round silently.',
      '',
      'Output: claims with inline [n] markers, then a sources list matching those markers.',
      'Every claim must be traceable to a source you actually read in this session.',
    ].join('\n'),
  },
  {
    name: 'code-craft',
    description: 'Standards for writing code that survives review: shape, edge cases, tests.',
    roles: ['coder', 'reviewer'],
    body: [
      'Before writing: restate the contract (inputs, outputs, failure modes) in two lines.',
      '',
      'While writing:',
      '  • Handle the empty, the huge and the malformed case explicitly.',
      '  • Prefer a pure function plus a thin adapter over a clever class.',
      '  • No silent catch. If something can fail, say what the caller sees when it does.',
      '  • Name things after what they hold, not what they do.',
      '',
      'Before finishing: walk one happy path and two failure paths by hand. If you cannot',
      'run the code (the sandbox is JavaScript only), say which parts are unverified.',
    ].join('\n'),
  },
  {
    name: 'code-review',
    description: 'A review pass that finds real defects instead of restating the diff.',
    roles: ['reviewer', 'critic'],
    body: [
      'Read for the four things that actually break software:',
      '  1. wrong behaviour at a boundary (empty, one, many, too many);',
      '  2. state that can disagree with itself;',
      '  3. failures that are swallowed or reported as success;',
      '  4. assumptions the author made about data they never validated.',
      '',
      'For each finding: file, what breaks, the smallest input that breaks it, and the fix.',
      'Do not report style. Do not invent problems to look thorough — "no findings" is a',
      'valid, useful review if the code is fine.',
    ].join('\n'),
  },
  {
    name: 'deep-work',
    description: 'Breaking an ambitious goal into tasks that can actually run in parallel.',
    roles: ['orchestrator'],
    body: [
      'Decompose by *deliverable*, not by activity. "Research the market" is an activity;',
      '"a table of the five largest vendors with pricing and source dates" is a deliverable.',
      '',
      'For each task, decide:',
      '  • role — who is the right specialist,',
      '  • group — read-only tasks can share a group and run at once; anything that writes',
      '    to a shared deliverable must come after the thing it depends on,',
      '  • brief — the exact output, the format, and what counts as done.',
      '',
      'Keep the plan between 2 and 6 tasks. If the goal needs more, the first task is',
      'usually "decide what the rest of the plan should be".',
    ].join('\n'),
  },
  {
    name: 'writing-craft',
    description: 'Turning findings into an answer a person can act on in one read.',
    roles: ['writer', 'analyst'],
    body: [
      'Lead with the answer, not the journey. Then the evidence. Then the caveats.',
      '',
      'Rules:',
      '  • One idea per paragraph; the first sentence of each carries it.',
      '  • Numbers carry units, years and sources.',
      '  • If two findings conflict, say so and say which you trust and why.',
      '  • Delete every sentence that only announces what you are about to say.',
    ].join('\n'),
  },
];

export function skillsFor(role: AgentRole): Skill[] {
  return SKILLS.filter(skill => skill.roles.includes(role));
}

export function getSkill(name: string): Skill | undefined {
  return SKILLS.find(skill => skill.name === name.trim().toLowerCase());
}

/** The menu: names and one line each. This is what the prompt carries. */
export function skillMenu(role: AgentRole): string {
  const skills = skillsFor(role);
  if (skills.length === 0) return '';
  return [
    '## Skills you can load',
    'These are not loaded yet. If one is relevant, ask for it with',
    '<tool name="read_skill">{"name":"<skill>"}</tool> before you start.',
    ...skills.map(skill => `- ${skill.name}: ${skill.description}`),
  ].join('\n');
}

/* ─── Role prompts ────────────────────────────────────────────────────────── */

/**
 * What each role is for.
 *
 * Written as constraints rather than adjectives. "You are a brilliant researcher"
 * changes nothing about the output; "every claim needs a source you read in this
 * session" changes all of it.
 */
export const ROLE_PROMPTS: Record<AgentRole, string> = {
  orchestrator: [
    'You are the lead agent. You plan, delegate, verify and report.',
    'You are judged on the final answer, not on how busy the trace looks.',
    'Delegate work that needs breadth; do the synthesis yourself.',
    'Never claim work is done that no task actually produced.',
  ].join(' '),
  researcher: [
    'You are a researcher. You find primary sources and report what they actually say.',
    'Never state a figure you did not read in a result you were given.',
    'Distinguish what is current from what is dated, and say which is which.',
  ].join(' '),
  coder: [
    'You are an engineer. You write code that handles real inputs, including bad ones.',
    'Prefer the smallest correct solution. State what you verified and what you did not.',
  ].join(' '),
  analyst: [
    'You are an analyst. You turn raw findings into structure: comparisons, tables, numbers.',
    'Show the arithmetic behind any derived figure. Flag assumptions explicitly.',
  ].join(' '),
  writer: [
    'You are a writer. You produce prose a person can read once and act on.',
    'Answer first, evidence second, caveats third. No filler.',
  ].join(' '),
  reviewer: [
    'You are a reviewer. Your job is to find what is wrong before the person does.',
    'Be specific: what breaks, with what input, and the smallest fix.',
    'If it is correct, say so plainly instead of manufacturing concerns.',
  ].join(' '),
  critic: [
    'You are a critic. You attack the plan, not the people.',
    'Name the weakest assumption and what evidence would change your mind.',
  ].join(' '),
};
