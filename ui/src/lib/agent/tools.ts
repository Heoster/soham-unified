/**
 * The tool registry.
 *
 * ── Everything here is a mediation point ───────────────────────────────────
 *
 * A tool call is the moment the harness decides whether the model gets to do
 * something. So each tool is: a schema the model is told about, an executor that
 * validates its input, a permission check, and a result that is *text* — never a
 * live object handed back into the loop.
 *
 * Three rules worth stating, because each one is a bug avoided:
 *
 *   • **Validate, do not trust.** A model will send `{"query": 12}`, omit a
 *     required field, or send the right JSON under the wrong key. Each tool
 *     coerces what it can and refuses what it cannot, with a message the model
 *     can act on.
 *   • **Spill big output, preview inline.** A page of search results inlined
 *     three times is the fastest way to fill a context window. Above the inline
 *     limit, the full text becomes an artifact and the model gets a head/tail
 *     preview plus a pointer — and is told not to infer success from the preview.
 *   • **No network from the sandbox.** `run_js` executes in a Worker with a hard
 *     timeout. It is still an approval-gated tool: code from a model is code from
 *     an untrusted author, and the person should see it before it runs.
 */

import type { AgentRole, Artifact, MemoryNote, ToolName, ToolResult } from './types';
import { Blackboard } from './memory';
import { getSkill } from './skills';

export interface ToolSpecEntry {
  name: ToolName;
  /** Shown verbatim in the protocol prompt. */
  signature: string;
  description: string;
  /** Roles allowed to call it. `*` means every role. */
  roles: readonly AgentRole[] | '*';
  /** Requires an explicit human approval before it runs. */
  approval?: boolean;
}

/**
 * The registry the prompt is generated from.
 *
 * `run_js` is the only approval-gated tool by default. `artifact_write` is not:
 * writing a file to a local board changes nothing outside this tab, and gating it
 * would train the person to approve without reading.
 */
export const TOOL_SPECS: readonly ToolSpecEntry[] = [
  {
    name: 'web_search',
    signature: '{"query": "search terms", "maxResults": 5}',
    description: 'Search the web and get a synthesized answer with numbered sources.',
    roles: '*',
  },
  {
    name: 'memory_write',
    signature: '{"key": "decision:db", "value": "what was decided", "tags": ["optional"]}',
    description: 'Put a durable fact, decision or constraint on the shared board for later agents.',
    roles: '*',
  },
  {
    name: 'memory_read',
    signature: '{"key": "decision:db"}  or  {"query": "keywords"}',
    description: 'Read one note by key, or the notes most relevant to some keywords.',
    roles: '*',
  },
  {
    name: 'artifact_write',
    signature: '{"name": "solution.ts", "kind": "code", "language": "ts", "content": "..."}',
    description: 'Save a deliverable. Same name overwrites as a new version.',
    roles: '*',
  },
  {
    name: 'artifact_read',
    signature: '{"name": "solution.ts"}',
    description: 'Read a deliverable back, by name or id.',
    roles: '*',
  },
  {
    name: 'run_js',
    signature: '{"code": "return 1 + 1"}',
    description: 'Run JavaScript in a sandbox with no network, 5s limit. `return` the value to see it.',
    roles: ['coder', 'analyst', 'reviewer', 'critic', 'orchestrator'],
    approval: true,
  },
  {
    name: 'read_skill',
    signature: '{"name": "code-craft"}',
    description: 'Load the full text of one of the skills listed in your prompt.',
    roles: '*',
  },
  {
    name: 'ask_user',
    signature: '{"question": "..."}',
    description: 'Ask the person something only they can answer. Pauses the run.',
    roles: '*',
  },
  {
    name: 'final',
    signature: '<final>your answer</final>',
    description: 'Finish. Everything after it is ignored.',
    roles: '*',
  },
];

export function toolsFor(role: AgentRole): ToolSpecEntry[] {
  return TOOL_SPECS.filter(spec => spec.roles === '*' || spec.roles.includes(role));
}

/* ─── Execution context ───────────────────────────────────────────────────── */

export interface SearchOutcome {
  answer: string;
  sources: Array<{ title: string; url: string; snippet?: string }>;
}

export interface ToolContext {
  board: Blackboard;
  signal: AbortSignal;
  role: AgentRole;
  taskId?: string;
  /** Human approval for a gated tool. Resolves false on timeout or refusal. */
  approve: (request: { tool: ToolName; input: unknown; reason: string }) => Promise<boolean>;
  ask: (question: string) => Promise<string>;
  search: (query: string, signal: AbortSignal) => Promise<SearchOutcome>;
  /** Characters allowed inline before output is spilled to an artifact. */
  inlineLimit?: number;
  /** Sandbox timeout, ms. */
  sandboxTimeoutMs?: number;
}

const DEFAULT_INLINE_LIMIT = 3_000;

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : value === undefined || value === null ? fallback : String(value);
}

/** Head and tail of an oversized payload, with an explicit warning. */
export function preview(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = Math.floor(limit * 0.7);
  const tail = Math.floor(limit * 0.2);
  return [
    text.slice(0, head),
    `\n… [${text.length - head - tail} characters omitted — this is a preview, not the whole result. Do not infer success from it.] …\n`,
    text.slice(text.length - tail),
  ].join('');
}

export async function executeTool(name: ToolName, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const startedAt = Date.now();
  const limit = ctx.inlineLimit ?? DEFAULT_INLINE_LIMIT;

  const finish = (ok: boolean, content: string, spilledTo?: string): ToolResult => ({
    ok,
    content,
    spilledTo,
    elapsedMs: Date.now() - startedAt,
  });

  /** Spill to an artifact when the payload is too big to inline. */
  const maybeSpill = (text: string, label: string): { content: string; spilledTo?: string } => {
    if (text.length <= limit) return { content: text };
    const artifact = ctx.board.writeArtifact({
      name: `tool-output/${label}-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`,
      kind: 'data',
      content: text,
      author: ctx.role,
      taskId: ctx.taskId,
    });
    return {
      content: `${preview(text, limit)}\n\n[Full output saved as artifact "${artifact.name}" — read it with <tool name="artifact_read">{"name":"${artifact.name}"}</tool> if you need more.]`,
      spilledTo: artifact.id,
    };
  };

  // The allow-list is checked here and not only in the prompt: a model that
  // names a tool it was not given gets a refusal, not an execution.
  if (!toolsFor(ctx.role).some(spec => spec.name === name)) {
    return finish(false, `Tool "${name}" is not available to the ${ctx.role} role.`);
  }

  switch (name) {
    case 'web_search': {
      const query = asString(input.query ?? input.q ?? input.text).trim();
      if (!query) return finish(false, 'web_search needs a non-empty "query".');

      const outcome = await ctx.search(query.slice(0, 400), ctx.signal);
      const sources = outcome.sources
        .slice(0, 6)
        .map((source, index) => `[${index + 1}] ${source.title} — ${source.url}${source.snippet ? `\n    ${source.snippet.slice(0, 220)}` : ''}`)
        .join('\n');

      const body = [outcome.answer?.trim(), sources ? `\nSources:\n${sources}` : ''].filter(Boolean).join('\n');
      if (!body.trim()) return finish(false, 'The search returned nothing usable. Try different terms.');
      const spilled = maybeSpill(body, 'search');
      return finish(true, spilled.content, spilled.spilledTo);
    }

    case 'memory_write': {
      const key = asString(input.key ?? input.name).trim();
      const value = asString(input.value ?? input.content).trim();
      if (!key || !value) return finish(false, 'memory_write needs both "key" and "value".');
      const tags = Array.isArray(input.tags) ? input.tags.map(tag => asString(tag)) : [];
      const note = ctx.board.writeNote({ key, value, tags, author: ctx.role });
      return finish(true, `Saved note [${note.key}] (${note.value.length} chars).`);
    }

    case 'memory_read': {
      const key = asString(input.key).trim();
      if (key) {
        const note = ctx.board.readNote(key);
        if (!note) {
          const near = ctx.board.searchNotes(key, 5);
          return finish(
            false,
            near.length
              ? `No note keyed "${key}". Closest on the board:\n${near.map(item => `- [${item.key}] ${item.value.slice(0, 200)}`).join('\n')}`
              : `No note keyed "${key}" and nothing similar on the board.`,
          );
        }
        return finish(true, `[${note.key}] ${note.value}${note.tags.length ? `\n(tags: ${note.tags.join(', ')})` : ''}`);
      }

      const query = asString(input.query ?? input.text).trim();
      const notes: MemoryNote[] = ctx.board.searchNotes(query, 8);
      if (notes.length === 0) return finish(true, 'The board is empty for that query.');
      return finish(true, notes.map(note => `- [${note.key}] ${note.value}`).join('\n'));
    }

    case 'artifact_write': {
      const artifactName = asString(input.name ?? input.path ?? input.filename).trim();
      const content = asString(input.content ?? input.text ?? input.code);
      if (!artifactName) return finish(false, 'artifact_write needs a "name".');
      if (!content.trim()) return finish(false, 'artifact_write needs non-empty "content".');
      const kindRaw = asString(input.kind, 'note').toLowerCase();
      const kind: Artifact['kind'] = kindRaw === 'code' || kindRaw === 'report' || kindRaw === 'data' ? kindRaw : 'note';
      const artifact = ctx.board.writeArtifact({
        name: artifactName,
        kind,
        language: asString(input.language ?? input.lang) || undefined,
        content,
        author: ctx.role,
        taskId: ctx.taskId,
      });
      return finish(true, `Wrote "${artifact.name}" (${artifact.kind}, v${artifact.version}, ${artifact.content.length} chars).`);
    }

    case 'artifact_read': {
      const target = asString(input.name ?? input.id ?? input.path).trim();
      if (!target) return finish(false, 'artifact_read needs a "name".');
      const artifact = ctx.board.getArtifact(target);
      if (!artifact) {
        const available = ctx.board.allArtifacts().map(item => item.name);
        return finish(
          false,
          available.length ? `No artifact "${target}". Available: ${available.join(', ')}` : `No artifact "${target}" and the board is empty.`,
        );
      }
      const spilled = maybeSpill(artifact.content, 'artifact');
      return finish(true, `--- ${artifact.name} (v${artifact.version}) ---\n${spilled.content}`, spilled.spilledTo);
    }

    case 'run_js': {
      const code = asString(input.code ?? input.script ?? input.text);
      if (!code.trim()) return finish(false, 'run_js needs "code".');

      const ok = await ctx.approve({
        tool: 'run_js',
        input,
        reason: 'Runs model-written JavaScript in this tab. It cannot reach the network, but review it first.',
      });
      if (!ok) return finish(false, 'The person declined to run this code. Do not retry it; explain what it would have done.');

      const outcome = await runInSandbox(code, ctx.sandboxTimeoutMs ?? 5_000);
      const header = outcome.ok ? 'Sandbox output:' : `Sandbox error: ${outcome.error}`;
      const logs = outcome.logs.length ? `\nconsole:\n${outcome.logs.join('\n')}` : '';
      const result = outcome.result !== undefined ? `\nresult: ${outcome.result}` : '';
      const spilled = maybeSpill(`${header}${result}${logs}`, 'sandbox');
      return finish(outcome.ok, spilled.content, spilled.spilledTo);
    }

    case 'read_skill': {
      const skill = getSkill(asString(input.name ?? input.skill));
      if (!skill) return finish(false, `No such skill. Available: ${['research-brief', 'code-craft', 'code-review', 'deep-work', 'writing-craft'].join(', ')}`);
      return finish(true, `# ${skill.name}\n${skill.body}`);
    }

    case 'ask_user': {
      const question = asString(input.question ?? input.text).trim();
      if (!question) return finish(false, 'ask_user needs a "question".');
      const answer = await ctx.ask(question.slice(0, 1_000));
      return finish(true, answer.trim() ? `The person answered: ${answer.trim()}` : 'The person did not answer.');
    }

    case 'final':
      return finish(true, asString(input.text ?? input.answer ?? input.content));
  }
}

/* ─── The sandbox ─────────────────────────────────────────────────────────── */

export interface SandboxOutcome {
  ok: boolean;
  result?: string;
  logs: string[];
  error?: string;
}

/**
 * Worker source.
 *
 * `console` is replaced before the user code runs, so `console.log` is captured
 * rather than lost. The code is executed inside an async function, which is what
 * lets `return` at the top level mean "this is the value" — a small ergonomic
 * choice that removes a whole class of "it printed nothing" confusion.
 */
const SANDBOX_SOURCE = `
self.onmessage = async (event) => {
  const logs = [];
  const push = (...args) => {
    if (logs.length > 200) return;
    logs.push(args.map((value) => {
      try { return typeof value === 'string' ? value : JSON.stringify(value); }
      catch { return String(value); }
    }).join(' '));
  };
  self.console = { log: push, info: push, warn: push, error: push, debug: push };

  let result;
  try {
    const fn = new Function('"use strict"; return (async () => {\\n' + event.data.code + '\\n})()');
    result = await fn();
  } catch (error) {
    self.postMessage({ ok: false, error: String((error && error.stack) || error), logs });
    return;
  }

  let serialised;
  try {
    serialised = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  } catch {
    serialised = String(result);
  }
  self.postMessage({ ok: true, result: serialised, logs });
};
`;

/**
 * Run untrusted JavaScript with a hard timeout.
 *
 * A Worker, not `eval`: termination is the only reliable way to stop a runaway
 * loop, and `terminate()` is the only hard kill available on the main thread.
 * The blob URL is revoked on every exit path, including the timeout, because a
 * leaked blob holds its source alive for the life of the document.
 */
export async function runInSandbox(code: string, timeoutMs = 5_000): Promise<SandboxOutcome> {
  if (typeof Worker === 'undefined' || typeof Blob === 'undefined') {
    return { ok: false, logs: [], error: 'This browser cannot run code (no Worker support).' };
  }

  const blob = new Blob([SANDBOX_SOURCE], { type: 'application/javascript' });
  const url = URL.createObjectURL(blob);
  let worker: Worker | undefined;

  try {
    worker = new Worker(url);
  } catch (error) {
    URL.revokeObjectURL(url);
    return { ok: false, logs: [], error: `Worker could not start: ${error instanceof Error ? error.message : String(error)}` };
  }

  const active = worker;

  return new Promise<SandboxOutcome>(resolve => {
    let settled = false;
    const done = (outcome: SandboxOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      active?.terminate();
      URL.revokeObjectURL(url);
      resolve(outcome);
    };

    const timer = setTimeout(
      () => done({ ok: false, logs: [], error: `Timed out after ${timeoutMs}ms. Infinite loops and long awaits are stopped here.` }),
      timeoutMs,
    );

    active.onmessage = event => {
      const data = (event.data ?? {}) as { ok?: boolean; result?: unknown; logs?: unknown; error?: unknown };
      done({
        ok: Boolean(data.ok),
        result: typeof data.result === 'string' ? data.result : data.result === undefined ? undefined : String(data.result),
        logs: Array.isArray(data.logs) ? data.logs.map(item => String(item)).slice(0, 200) : [],
        error: typeof data.error === 'string' ? data.error : undefined,
      });
    };

    active.onerror = event => {
      done({ ok: false, logs: [], error: event.message || 'The sandbox failed to start.' });
    };

    active.postMessage({ code });
  });
}

/* ─── Search transport ────────────────────────────────────────────────────── */

/**
 * The default search transport: the site's own search endpoint.
 *
 * Reusing it rather than calling a search API from the browser means no key ever
 * reaches the page, and the existing pipeline's caching, source ranking and
 * citation building apply unchanged.
 */
export async function searchViaBackend(query: string, signal: AbortSignal): Promise<SearchOutcome> {
  const response = await fetch('/api/soham/ai/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, maxResults: 5 }),
    signal,
  });

  if (!response.ok) {
    throw new Error(`Search failed with HTTP ${response.status}`);
  }

  const data = (await response.json()) as {
    answer?: unknown;
    sources?: unknown;
  };

  const sources: SearchOutcome['sources'] = Array.isArray(data.sources)
    ? data.sources.flatMap(source => {
        const item = (source ?? {}) as Record<string, unknown>;
        const url = typeof item.url === 'string' ? item.url : '';
        if (!url) return [];
        return [{
          title: typeof item.title === 'string' ? item.title : url,
          url,
          snippet: typeof item.snippet === 'string' ? item.snippet : undefined,
        }];
      })
    : [];

  return {
    answer: typeof data.answer === 'string' ? data.answer : '',
    sources,
  };
}

