/**
 * The wire protocol between the model and the harness.
 *
 * ── Why not native tool calling ───────────────────────────────────────────
 *
 * Because this harness runs on whatever model the person has a key for, and
 * "native tool calling" is not one API — it is a different schema, a different
 * finish-reason, and a different failure mode per provider, with free-tier models
 * that claim support and then emit the call as prose anyway. The repo already has
 * a rule against depending on it, and this is why: one provider's tool call is
 * another provider's wall of text.
 *
 * So the contract is text, and the harness owns the parsing:
 *
 *   <think>why I am doing this</think>
 *   <tool name="web_search">{"query": "..."}</tool>
 *   <artifact name="solve.ts" kind="code">…</artifact>
 *   <delegate role="researcher" brief="…"/>
 *   <final>the answer</final>
 *
 * A model that ignores the format is not silently obeyed: the parser reports
 * `none`, and the harness re-prompts once with a corrective reminder before it
 * spends another step. The format is checked by code, so a model cannot "decide"
 * to call a tool it was not given.
 */

import type { AgentRole, Plan, PlannedTask, ToolName } from './types';

/** Tools a model may name. Anything else is a protocol violation, not a tool. */
export const TOOL_NAMES: readonly ToolName[] = [
  'web_search',
  'web_read',
  'youtube',
  'time_now',
  'location',
  'memory_write',
  'memory_read',
  'artifact_write',
  'artifact_read',
  'run_js',
  'read_skill',
  'ask_user',
  'final',
];

export type AgentAction =
  | { kind: 'think'; text: string; index: number }
  | { kind: 'tool'; tool: ToolName; input: Record<string, unknown>; raw: string; index: number }
  | { kind: 'artifact'; name: string; artifactKind: 'code' | 'report' | 'note' | 'data'; language?: string; content: string; index: number }
  | { kind: 'delegate'; role: AgentRole; brief: string; title?: string; index: number }
  | { kind: 'ask'; question: string; index: number }
  | { kind: 'final'; text: string; index: number }
  | { kind: 'plan'; plan: Plan; index: number };

const ROLE_ALIASES: Record<string, AgentRole> = {
  orchestrator: 'orchestrator',
  planner: 'orchestrator',
  researcher: 'researcher',
  research: 'researcher',
  search: 'researcher',
  coder: 'coder',
  coder_agent: 'coder',
  engineer: 'coder',
  programmer: 'coder',
  analyst: 'analyst',
  data: 'analyst',
  writer: 'writer',
  author: 'writer',
  reviewer: 'reviewer',
  review: 'reviewer',
  critic: 'critic',
};

export function normaliseRole(value: unknown): AgentRole {
  const key = String(value ?? '').trim().toLowerCase();
  return ROLE_ALIASES[key] ?? 'analyst';
}

/** Case-insensitive tag scan that keeps the text between matching tags. */
function findAll(text: string, tag: string): Array<{ start: number; end: number; attrs: string; body: string }> {
  const pattern = new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}>`, 'gi');
  const out: Array<{ start: number; end: number; attrs: string; body: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    out.push({ start: match.index, end: match.index + match[0].length, attrs: match[1] ?? '', body: match[2] ?? '' });
  }
  return out;
}

/** Self-closing form, `<delegate ... />`, which models reach for on their own. */
function findAllSelfClosing(text: string, tag: string): Array<{ start: number; end: number; attrs: string }> {
  const pattern = new RegExp(`<${tag}\\b([^>]*?)/>`, 'gi');
  const out: Array<{ start: number; end: number; attrs: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    out.push({ start: match.index, end: match.index + match[0].length, attrs: match[1] ?? '' });
  }
  return out;
}

function attr(attrs: string, name: string): string | undefined {
  const pattern = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i');
  const match = attrs.match(pattern);
  return match ? (match[2] ?? match[3]) : undefined;
}

/**
 * Parse one JSON object out of whatever the model actually wrote.
 *
 * Models wrap JSON in fences, prefix it with a sentence, or emit a trailing
 * comma. Failing the whole step for that is user-hostile when the intent is
 * obvious, so: strip fences, take the outermost braces, then try; if that fails,
 * try a light repair. If it still fails, the caller gets `null` and decides.
 */
export function parseJsonLoose(raw: string): unknown {
  const text = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  if (!text) return null;

  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  const candidate = first >= 0 && last > first ? text.slice(first, last + 1) : text;

  try {
    return JSON.parse(candidate);
  } catch {
    /* fall through to the repair pass */
  }

  const repaired = candidate
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:/g, '$1"$2":')
    .replace(/'/g, '"');

  try {
    return JSON.parse(repaired);
  } catch {
    return null;
  }
}

/** Coerce model-authored JSON into a Plan the harness can trust to run. */
export function parsePlan(raw: string, input: { maxTasks: number }): Plan | null {
  const data = parseJsonLoose(raw);
  if (!data || typeof data !== 'object') return null;

  const source = data as Record<string, unknown>;
  const rawTasks = Array.isArray(source.tasks) ? source.tasks : Array.isArray(source.steps) ? source.steps : [];
  if (rawTasks.length === 0) return null;

  const tasks: PlannedTask[] = [];
  rawTasks.slice(0, input.maxTasks).forEach((entry, index) => {
    const task = (entry ?? {}) as Record<string, unknown>;
    const title = String(task.title ?? task.name ?? task.task ?? `Step ${index + 1}`).slice(0, 120);
    const brief = String(task.brief ?? task.description ?? task.instructions ?? title).slice(0, 2_000);
    const role = normaliseRole(task.role ?? task.agent ?? task.type);
    // Missing group means "its own group", not "group 0": an ungrouped plan
    // must serialize, because we cannot tell a read-only task from a write.
    const groupValue = task.group ?? task.parallelGroup;
    const groupRaw = groupValue === undefined || groupValue === null ? index : Number(groupValue);

    tasks.push({
      id: `t${index + 1}`,
      title,
      role,
      brief,
      // A missing group means "after the previous task". Group 0 is serialized by
      // the harness, so an ungrouped plan can never accidentally fan out writes.
      group: Number.isFinite(groupRaw) ? groupRaw : index,
      status: 'pending',
    });
  });

  return {
    goal: String(source.goal ?? '').slice(0, 2_000) || 'Complete the request',
    definitionOfDone: String(source.definitionOfDone ?? source.done ?? source.success ?? '').slice(0, 1_000),
    tasks,
  };
}

/**
 * Parse a model turn into ordered actions.
 *
 * Everything is returned, not just the first hit: a model that thinks and then
 * calls a tool in one turn should have both recorded, because the thought is the
 * most useful part of the trace when something goes wrong.
 */
export function parseActions(text: string, options: { maxTasks?: number; allowPlan?: boolean } = {}): AgentAction[] {
  const actions: AgentAction[] = [];

  if (options.allowPlan) {
    for (const block of findAll(text, 'plan')) {
      const plan = parsePlan(block.body || block.attrs, { maxTasks: options.maxTasks ?? 6 });
      if (plan) actions.push({ kind: 'plan', plan, index: block.start });
    }
  }

  for (const block of findAll(text, 'think')) {
    const thought = block.body.trim();
    if (thought) actions.push({ kind: 'think', text: thought.slice(0, 4_000), index: block.start });
  }

  for (const block of findAll(text, 'tool')) {
    const name = attr(block.attrs, 'name') ?? block.body.trim().split(/\s/)[0];
    const tool = TOOL_NAMES.find(candidate => candidate === String(name).trim().toLowerCase());
    const payloadText = name && block.body.trim().startsWith(String(name))
      ? block.body.trim().slice(String(name).length).trim()
      : block.body;

    if (!tool) {
      // A named tool that does not exist is worth surfacing, so the caller can
      // re-prompt with the real menu rather than pretending it ran.
      actions.push({
        kind: 'tool',
        tool: 'final',
        input: { __invalidTool: String(name ?? ''), __raw: block.body.slice(0, 500) },
        raw: block.body,
        index: block.start,
      });
      continue;
    }

    const parsed = parseJsonLoose(payloadText);
    const input =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : { text: payloadText.trim().slice(0, 4_000) };

    actions.push({ kind: 'tool', tool, input, raw: block.body, index: block.start });
  }

  for (const block of findAll(text, 'artifact')) {
    const name = attr(block.attrs, 'name') ?? attr(block.attrs, 'path') ?? `artifact-${actions.length + 1}.txt`;
    const kindAttr = (attr(block.attrs, 'kind') ?? 'note').toLowerCase();
    const artifactKind =
      kindAttr === 'code' || kindAttr === 'report' || kindAttr === 'data' ? artifactKindOf(kindAttr) : 'note';
    actions.push({
      kind: 'artifact',
      name,
      artifactKind,
      language: attr(block.attrs, 'language') ?? attr(block.attrs, 'lang'),
      content: block.body.replace(/^\n/, ''),
      index: block.start,
    });
  }

  const delegateBlocks = findAll(text, 'delegate');
  const delegateSelf = findAllSelfClosing(text, 'delegate');
  for (const block of delegateBlocks) {
    const role = normaliseRole(attr(block.attrs, 'role') ?? attr(block.attrs, 'agent'));
    const brief = attr(block.attrs, 'brief') ?? attr(block.attrs, 'task') ?? block.body.trim();
    if (brief) actions.push({ kind: 'delegate', role, brief: brief.slice(0, 2_000), title: attr(block.attrs, 'title'), index: block.start });
  }
  for (const block of delegateSelf) {
    const role = normaliseRole(attr(block.attrs, 'role') ?? attr(block.attrs, 'agent'));
    const brief = attr(block.attrs, 'brief') ?? attr(block.attrs, 'task');
    if (brief) actions.push({ kind: 'delegate', role, brief: brief.slice(0, 2_000), title: attr(block.attrs, 'title'), index: block.start });
  }

  for (const block of findAll(text, 'ask')) {
    const question = block.body.trim();
    if (question) actions.push({ kind: 'ask', question: question.slice(0, 1_000), index: block.start });
  }

  for (const block of findAll(text, 'final')) {
    actions.push({ kind: 'final', text: block.body.trim(), index: block.start });
  }
  for (const block of findAll(text, 'answer')) {
    actions.push({ kind: 'final', text: block.body.trim(), index: block.start });
  }

  return actions.sort((a, b) => a.index - b.index);
}

function artifactKindOf(value: string): 'code' | 'report' | 'data' {
  return value === 'code' || value === 'report' ? value : 'data';
}

/* ─── Prompts ─────────────────────────────────────────────────────────────── */

/**
 * The protocol card, injected into every agent's system prompt.
 *
 * Kept short and mechanical. Persona belongs in the role prompt; this is the
 * grammar, and it is the part the model must not improvise on.
 */
export function protocolPrompt(options: {
  tools: ReadonlyArray<{ name: ToolName; signature: string; description: string }>;
  allowDelegate: boolean;
}): string {
  const toolLines = options.tools
    .map(tool => `  <tool name="${tool.name}">${tool.signature}</tool>  — ${tool.description}`)
    .join('\n');

  return [
    '## How to act',
    '',
    'You reply with plain text plus at most a few tags. The runtime executes the tags and',
    'returns the result; you never see a hidden tool result you did not ask for.',
    '',
    'Available tags:',
    '',
    '  <think>one short paragraph of reasoning</think>   (optional, shown in the trace)',
    toolLines,
    options.allowDelegate
      ? '  <delegate role="researcher|coder|analyst|writer|reviewer" brief="what to do" />  — hands a scoped job to a fresh agent with its own context'
      : '',
    '  <artifact name="solution.ts" kind="code" language="ts">file contents</artifact>  — writes a deliverable',
    '  <ask>a question only the user can answer</ask>',
    '  <final>the answer</final>',
    '',
    'Rules:',
    '  • One tool call per turn. Wait for its result before the next.',
    '  • JSON inside a tool tag must be valid JSON, single line or pretty-printed.',
    '  • Do not invent tool results, file contents, sources or numbers.',
    '  • When the goal is met, end with <final>. Nothing after it is read.',
    '  • If you are stuck after reading a tool result, change approach; repeating the same call is detected and refused.',
  ]
    .filter(line => line !== '')
    .join('\n');
}
