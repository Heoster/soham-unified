/**
 * Shared memory between agents — the blackboard.
 *
 * ── Why a shared board rather than a shared conversation ───────────────────
 *
 * If subagents talked to each other through one growing transcript, every agent
 * would pay for every other agent's reading, and the orchestrator's context would
 * drown in work it does not need. That is the failure mode the research is
 * blunt about: a five-agent pipeline sharing one thread ends up carrying tens of
 * thousands of tokens of other agents' output.
 *
 * So the boundary is a board, not a room. Each agent gets:
 *
 *   • a **scoped brief** (what to do, and only that);
 *   • **retrieved** notes and artifacts relevant to its brief — not all of them;
 *   • **its own** conversation, which is discarded when it finishes.
 *
 * What it writes back is durable: a note (a fact, a decision, a constraint) or an
 * artifact (a deliverable). The orchestrator reads the summaries, never the
 * transcripts. That is what keeps a long session's context flat while the work
 * keeps accumulating.
 *
 * ── Retrieval without embeddings ───────────────────────────────────────────
 *
 * Keyword scoring, not vectors. The board holds tens of items, the query is one
 * sentence, and a round trip to an embedding model per subagent would cost more
 * latency than the retrieval is worth. Weights are simple and explainable: a tag
 * hit beats a key hit beats a body hit, and newer items win ties.
 */

import type { AgentRole, Artifact, Checkpoint, ChatMessage, MemoryNote } from './types';

export interface BlackboardState {
  notes: MemoryNote[];
  artifacts: Artifact[];
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'what', 'when', 'where',
  'which', 'while', 'your', 'have', 'has', 'had', 'are', 'was', 'were', 'will', 'would', 'should',
  'could', 'can', 'may', 'might', 'must', 'not', 'but', 'you', 'our', 'its', 'their', 'them',
  'then', 'than', 'there', 'here', 'also', 'any', 'all', 'each', 'how', 'why', 'who', 'does',
]);

export function tokenise(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9\u00c0-\u024f]+/)
    .filter(word => word.length > 2 && !STOPWORDS.has(word));
}

/** Overlap score for one document against a set of terms. */
export function scoreTerms(haystack: string, terms: readonly string[]): number {
  if (terms.length === 0) return 0;
  const lower = haystack.toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (!lower.includes(term)) continue;
    // Whole-word hits are worth more than substring hits ("art" inside "start").
    const wordBoundary = new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
    score += wordBoundary.test(lower) ? 3 : 1;
  }
  return score;
}

function uid(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}${random}`;
}

export class Blackboard {
  private notes: MemoryNote[];
  private artifacts: Artifact[];

  constructor(state?: Partial<BlackboardState>) {
    this.notes = (state?.notes ?? []).map(note => ({ ...note }));
    this.artifacts = (state?.artifacts ?? []).map(artifact => ({ ...artifact }));
  }

  /* ── Notes ────────────────────────────────────────────────────────────── */

  /**
   * Upsert by key.
   *
   * A key is a namespace — `decision:db`, `constraint:budget`, `fact:audience` —
   * not a document. Writing the same key again replaces the value and keeps the
   * creation time, which is exactly what "the plan changed" looks like, and it
   * keeps the board from filling with near-duplicates of the same fact.
   */
  writeNote(input: { key: string; value: string; tags?: string[]; author: AgentRole | 'user' }): MemoryNote {
    const key = input.key.trim().slice(0, 120) || uid('note');
    const value = input.value.trim().slice(0, 4_000);
    const tags = (input.tags ?? []).map(tag => tag.trim().toLowerCase()).filter(Boolean).slice(0, 8);
    const now = Date.now();

    const existing = this.notes.find(note => note.key.toLowerCase() === key.toLowerCase());
    if (existing) {
      existing.value = value;
      existing.tags = tags;
      existing.updatedAt = now;
      return { ...existing };
    }

    const note: MemoryNote = {
      id: uid('m'),
      key,
      value,
      tags,
      author: input.author,
      createdAt: now,
      updatedAt: now,
    };
    this.notes.push(note);
    // Bounded: the board is working memory, not an archive. Artifacts are the
    // place for things that must not be dropped.
    if (this.notes.length > 200) this.notes.splice(0, this.notes.length - 200);
    return { ...note };
  }

  readNote(key: string): MemoryNote | undefined {
    const found = this.notes.find(note => note.key.toLowerCase() === key.trim().toLowerCase());
    return found ? { ...found } : undefined;
  }

  allNotes(): MemoryNote[] {
    return this.notes.map(note => ({ ...note }));
  }

  /** Notes relevant to a brief, best first. Empty query returns the newest. */
  searchNotes(query: string, limit = 8): MemoryNote[] {
    const terms = tokenise(query);
    if (terms.length === 0) {
      return [...this.notes].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit).map(note => ({ ...note }));
    }

    return this.notes
      .map(note => {
        const tagScore = scoreTerms(note.tags.join(' '), terms);
        const keyScore = scoreTerms(note.key, terms);
        const bodyScore = scoreTerms(note.value, terms);
        const recency = note.updatedAt / 1e13; // small tie-breaker, never dominant
        return { note, score: tagScore * 3 + keyScore * 2 + bodyScore + recency };
      })
      .filter(entry => entry.score > 0.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(entry => ({ ...entry.note }));
  }

  /* ── Artifacts ────────────────────────────────────────────────────────── */

  /**
   * Write a deliverable.
   *
   * Same name → new version, oldest content dropped. Versioning exists because a
   * coder agent revising its own file is the normal case, and seeing "v3" in the
   * trace is how a person knows they are looking at the latest attempt rather
   * than a stale one.
   */
  writeArtifact(input: {
    name: string;
    kind: Artifact['kind'];
    content: string;
    author: AgentRole | 'user';
    language?: string;
    taskId?: string;
  }): Artifact {
    const name = input.name.trim().slice(0, 200) || uid('artifact');
    const content = input.content.slice(0, 200_000);
    const existing = this.artifacts.find(artifact => artifact.name === name);
    const now = Date.now();

    if (existing) {
      existing.content = content;
      existing.kind = input.kind;
      existing.language = input.language ?? existing.language;
      existing.author = input.author;
      existing.taskId = input.taskId ?? existing.taskId;
      existing.version += 1;
      existing.createdAt = existing.createdAt || now;
      return { ...existing };
    }

    const artifact: Artifact = {
      id: uid('a'),
      name,
      kind: input.kind,
      language: input.language,
      content,
      author: input.author,
      taskId: input.taskId,
      version: 1,
      createdAt: now,
    };
    this.artifacts.push(artifact);
    return { ...artifact };
  }

  getArtifact(idOrName: string): Artifact | undefined {
    const found =
      this.artifacts.find(artifact => artifact.id === idOrName) ??
      this.artifacts.find(artifact => artifact.name === idOrName) ??
      this.artifacts.find(artifact => artifact.name.toLowerCase() === idOrName.toLowerCase());
    return found ? { ...found } : undefined;
  }

  allArtifacts(): Artifact[] {
    return this.artifacts.map(artifact => ({ ...artifact }));
  }

  searchArtifacts(query: string, limit = 6): Artifact[] {
    const terms = tokenise(query);
    if (terms.length === 0) return this.allArtifacts().slice(-limit);

    return this.artifacts
      .map(artifact => ({
        artifact,
        score: scoreTerms(artifact.name, terms) * 3 + scoreTerms(artifact.content.slice(0, 4_000), terms),
      }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(entry => ({ ...entry.artifact }));
  }

  toJSON(): BlackboardState {
    return {
      notes: this.notes.map(note => ({ ...note })),
      artifacts: this.artifacts.map(artifact => ({ ...artifact })),
    };
  }

  /* ── Prompt assembly ──────────────────────────────────────────────────── */

  /** What a subagent is told about the board. Short, scoped, and cited by key. */
  contextBlock(query: string, limitNotes = 6, limitArtifacts = 3): string {
    const notes = this.searchNotes(query, limitNotes);
    // Artifact names are cheap and worth knowing regardless of the query: an
    // agent that cannot see what exists will recreate a deliverable that is
    // already on the board. So: matches first, then the newest.
    const matched = this.searchArtifacts(query, limitArtifacts);
    const artifacts = matched.length > 0 ? matched : this.allArtifacts().slice(-limitArtifacts);

    if (notes.length === 0 && artifacts.length === 0) return '';

    const parts: string[] = ['## Shared memory (from earlier agents)'];

    if (notes.length > 0) {
      parts.push(
        notes
          .map(note => `- [${note.key}] ${note.value}${note.tags.length ? ` (tags: ${note.tags.join(', ')})` : ''}`)
          .join('\n'),
      );
    }

    if (artifacts.length > 0) {
      parts.push(
        'Artifacts already on the board:\n' +
          artifacts
            .map(artifact => `- ${artifact.name} (${artifact.kind}, v${artifact.version}, ${artifact.content.length} chars)`)
            .join('\n') +
          '\nRead one with <tool name="artifact_read">{"name":"<name>"}</tool> if you need its contents.',
      );
    }

    return parts.join('\n\n');
  }
}

/* ─── Compaction ──────────────────────────────────────────────────────────── */

export interface CompactionInput {
  checkpoint: Checkpoint;
  messages: ChatMessage[];
  /** Messages always kept verbatim (the live tail). */
  keepTail: number;
  /** Cheap model that does the summarizing. */
  summarize: (transcript: string, previous: string) => Promise<string>;
}

export interface CompactionResult {
  checkpoint: Checkpoint;
  messages: ChatMessage[];
  before: number;
  after: number;
  summary: string;
}

/**
 * Fold the older half of a transcript into a typed checkpoint.
 *
 * The shape is the important part, and it is the part that is usually got wrong:
 * a summary that only says "we discussed X" is useless to a resumed run. This one
 * keeps what a resumed run needs — where the work stands, what was decided, what
 * is forbidden, what was already tried and rejected — and keeps the last few
 * messages verbatim so the immediate thread is not paraphrased away.
 *
 * Folding is incremental: the previous checkpoint is part of the input, so the
 * cost of compaction is one summary of the delta, not a re-read of the session.
 */
export async function compactTranscript(input: CompactionInput): Promise<CompactionResult> {
  const before = input.messages.reduce((sum, message) => sum + message.content.length, 0);
  const keep = Math.max(0, Math.min(input.keepTail, input.messages.length));
  const tail = input.messages.slice(input.messages.length - keep);
  const older = input.messages.slice(0, input.messages.length - keep);

  if (older.length === 0) {
    return { checkpoint: input.checkpoint, messages: input.messages, before, after: before, summary: '' };
  }

  const transcript = older
    .map(message => `${message.role === 'assistant' ? 'Agent' : 'Runtime'}: ${message.content}`)
    .join('\n')
    .slice(-24_000);

  const previous = [
    input.checkpoint.state ? `Current state: ${input.checkpoint.state}` : '',
    input.checkpoint.decisions.length ? `Decisions: ${input.checkpoint.decisions.join('; ')}` : '',
    input.checkpoint.constraints.length ? `Constraints: ${input.checkpoint.constraints.join('; ')}` : '',
    input.checkpoint.rejected.length ? `Rejected: ${input.checkpoint.rejected.join('; ')}` : '',
    input.checkpoint.summaries.length ? `Earlier: ${input.checkpoint.summaries.slice(-3).join(' | ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const summary = (await input.summarize(transcript, previous)).trim().slice(0, 4_000);

  const after = tail.reduce((sum, message) => sum + message.content.length, 0);

  return {
    checkpoint: {
      ...input.checkpoint,
      summaries: [...input.checkpoint.summaries, summary].slice(-6),
      updatedAt: Date.now(),
    },
    messages: tail,
    before,
    after,
    summary,
  };
}

/** The prompt for the summarizing call. Deliberately mechanical. */
export const COMPACTION_PROMPT = [
  'You compress an agent transcript into a checkpoint another agent will resume from.',
  'Keep only what changes future decisions: current state, decisions taken, constraints,',
  'approaches ruled out, and the next steps. Drop pleasantries, restated goals and tool',
  'output that produced no conclusion. Write at most 12 short lines. No preamble.',
].join(' ');
