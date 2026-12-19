/**
 * The blackboard: what agents share, and what compaction keeps.
 */

import { describe, expect, it } from 'vitest';

import { Blackboard, compactTranscript, scoreTerms, tokenise } from './memory';
import type { Checkpoint } from './types';

const checkpoint = (patch: Partial<Checkpoint> = {}): Checkpoint => ({
  goal: 'g',
  state: 'starting',
  decisions: [],
  constraints: [],
  rejected: [],
  nextSteps: [],
  summaries: [],
  updatedAt: 0,
  ...patch,
});

describe('tokenise', () => {
  it('drops stopwords and short words', () => {
    expect(tokenise('What is the best database for a startup?')).toEqual(['best', 'database', 'startup']);
  });
});

describe('scoreTerms', () => {
  it('scores whole words above substrings', () => {
    const terms = ['art'];
    expect(scoreTerms('art direction', terms)).toBeGreaterThan(scoreTerms('start the cart', terms));
  });
});

describe('notes', () => {
  it('upserts by key instead of piling up duplicates', () => {
    const board = new Blackboard();
    const first = board.writeNote({ key: 'decision:db', value: 'sqlite', author: 'orchestrator' });
    const second = board.writeNote({ key: 'decision:db', value: 'postgres', author: 'orchestrator' });

    expect(board.allNotes()).toHaveLength(1);
    expect(second.id).toBe(first.id);
    expect(second.createdAt).toBe(first.createdAt);
    expect(board.readNote('decision:db')?.value).toBe('postgres');
  });

  it('is case-insensitive on keys', () => {
    const board = new Blackboard();
    board.writeNote({ key: 'Fact:Audience', value: 'students', author: 'researcher' });
    expect(board.readNote('fact:audience')?.value).toBe('students');
  });

  it('trims and bounds what it stores', () => {
    const board = new Blackboard();
    const note = board.writeNote({ key: 'k'.repeat(300), value: 'v'.repeat(9_000), author: 'analyst' });
    expect(note.key.length).toBe(120);
    expect(note.value.length).toBe(4_000);
  });

  it('ranks tag hits above key hits above body hits', () => {
    const board = new Blackboard();
    board.writeNote({ key: 'misc:one', value: 'pricing table for vendors', author: 'analyst' });
    board.writeNote({ key: 'pricing:note', value: 'see the table', author: 'analyst' });
    board.writeNote({ key: 'note:three', value: 'some text', tags: ['pricing'], author: 'analyst' });

    const ranked = board.searchNotes('pricing', 3);
    expect(ranked[0].tags).toContain('pricing');
    expect(ranked.map(note => note.key)).toContain('pricing:note');
  });

  it('returns the newest notes when the query is empty', () => {
    const board = new Blackboard();
    board.writeNote({ key: 'a', value: '1', author: 'analyst' });
    board.writeNote({ key: 'b', value: '2', author: 'analyst' });
    expect(board.searchNotes('', 1)).toHaveLength(1);
  });

  it('caps the board at 200 notes', () => {
    const board = new Blackboard();
    for (let index = 0; index < 260; index += 1) {
      board.writeNote({ key: `k${index}`, value: 'v', author: 'analyst' });
    }
    expect(board.allNotes()).toHaveLength(200);
    // The oldest were dropped, not the newest.
    expect(board.readNote('k259')?.value).toBe('v');
    expect(board.readNote('k0')).toBeUndefined();
  });
});

describe('artifacts', () => {
  it('versions by name instead of duplicating', () => {
    const board = new Blackboard();
    const v1 = board.writeArtifact({ name: 'solve.ts', kind: 'code', content: 'v1', author: 'coder' });
    const v2 = board.writeArtifact({ name: 'solve.ts', kind: 'code', content: 'v2', author: 'coder' });

    expect(board.allArtifacts()).toHaveLength(1);
    expect(v1.version).toBe(1);
    expect(v2.version).toBe(2);
    expect(v2.content).toBe('v2');
  });

  it('reads by id, exact name, or case-insensitive name', () => {
    const board = new Blackboard();
    const artifact = board.writeArtifact({ name: 'Report.md', kind: 'report', content: 'x', author: 'writer' });
    expect(board.getArtifact(artifact.id)?.name).toBe('Report.md');
    expect(board.getArtifact('Report.md')?.name).toBe('Report.md');
    expect(board.getArtifact('report.md')?.name).toBe('Report.md');
    expect(board.getArtifact('missing')).toBeUndefined();
  });

  it('finds artifacts by content, not just name', () => {
    const board = new Blackboard();
    board.writeArtifact({ name: 'notes.txt', kind: 'note', content: 'the pricing model is usage-based', author: 'analyst' });
    board.writeArtifact({ name: 'other.txt', kind: 'note', content: 'unrelated', author: 'analyst' });
    expect(board.searchArtifacts('pricing')).toHaveLength(1);
  });
});

describe('contextBlock', () => {
  it('is empty when the board is empty', () => {
    expect(new Blackboard().contextBlock('anything')).toBe('');
  });

  it('cites notes by key and lists artifacts without inlining them', () => {
    const board = new Blackboard();
    board.writeNote({ key: 'decision:db', value: 'postgres', tags: ['database'], author: 'orchestrator' });
    board.writeArtifact({ name: 'schema.sql', kind: 'code', content: 'CREATE TABLE t();', author: 'coder' });

    const block = board.contextBlock('which database?');
    expect(block).toContain('[decision:db] postgres');
    expect(block).toContain('schema.sql');
    // The body is not inlined — the agent has to ask for it.
    expect(block).not.toContain('CREATE TABLE');
    expect(block).toContain('artifact_read');
  });
});

describe('compactTranscript', () => {
  const messages = Array.from({ length: 10 }, (_, index) => ({
    role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
    content: `message ${index}`,
  }));

  it('keeps the tail verbatim and folds the rest into the checkpoint', async () => {
    const result = await compactTranscript({
      checkpoint: checkpoint(),
      messages,
      keepTail: 4,
      summarize: async transcript => `SUMMARY(${transcript.split('\n').length} lines)`,
    });

    expect(result.messages).toHaveLength(4);
    expect(result.messages[0].content).toBe('message 6');
    expect(result.checkpoint.summaries).toHaveLength(1);
    expect(result.checkpoint.summaries[0]).toContain('SUMMARY');
    expect(result.before).toBeGreaterThan(result.after);
  });

  it('folds forward rather than re-summarizing the world', async () => {
    const first = await compactTranscript({
      checkpoint: checkpoint(),
      messages,
      keepTail: 4,
      summarize: async () => 'first summary',
    });

    const seen: string[] = [];
    await compactTranscript({
      checkpoint: first.checkpoint,
      messages: first.messages.concat(messages.slice(0, 6)),
      keepTail: 4,
      summarize: async (_transcript, previous) => {
        seen.push(previous);
        return 'second summary';
      },
    });

    expect(seen[0]).toContain('first summary');
  });

  it('does nothing when everything fits in the tail', async () => {
    const result = await compactTranscript({
      checkpoint: checkpoint(),
      messages: messages.slice(0, 3),
      keepTail: 6,
      summarize: async () => 'should not run',
    });

    expect(result.messages).toHaveLength(3);
    expect(result.summary).toBe('');
    expect(result.checkpoint.summaries).toEqual([]);
  });

  it('keeps only the last six summaries', async () => {
    const result = await compactTranscript({
      checkpoint: checkpoint({ summaries: ['1', '2', '3', '4', '5', '6'] }),
      messages,
      keepTail: 2,
      summarize: async () => '7',
    });

    expect(result.checkpoint.summaries).toHaveLength(6);
    expect(result.checkpoint.summaries[5]).toBe('7');
    expect(result.checkpoint.summaries).not.toContain('1');
  });
});
