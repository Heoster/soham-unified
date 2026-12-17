/**
 * The `/memory/extract` contract.
 *
 * Both halves of it have been wrong in production at the same time, silently:
 * the request sent a field the route did not read (a `400` on every reply), and
 * the response was read as a list the route did not send (nothing written to
 * the local memory store). These tests pin both names and both shapes.
 */

import { describe, expect, it } from 'vitest';
import {
  buildDeviceMemoryExtractPayload,
  buildMemoryExtractPayload,
  readExtractedMemories,
} from './memory-extract-client';

describe('buildMemoryExtractPayload', () => {
  it('sends the field name the backend reads', () => {
    const payload = buildMemoryExtractPayload('I like chai', 'Noted — chai it is.', 'user-a');

    // The route reads `assistantResponse`; `assistantMessage` answered 400.
    expect(payload.assistantResponse).toBe('Noted — chai it is.');
    expect(payload).not.toHaveProperty('assistantMessage');
  });

  it('carries the user message and the claimed owner', () => {
    const payload = buildMemoryExtractPayload('hi', 'hello', 'user-a');

    expect(payload).toEqual({
      userMessage: 'hi',
      assistantResponse: 'hello',
      userId: 'user-a',
    });
  });

  it('serialises to exactly three fields', () => {
    // A stray field is a body the route may reject; keep the shape stable.
    expect(Object.keys(JSON.parse(JSON.stringify(buildMemoryExtractPayload('a', 'b', 'c'))))).toEqual([
      'userMessage',
      'assistantResponse',
      'userId',
    ]);
  });
});

/**
 * The device route (`POST /api/device/memory/extract`) is the anonymous half:
 * the server extracts and returns, the browser keeps the result. It must never
 * be handed an owner — the whole point is that there is no owner to name, and a
 * uid in that body would be a claim nothing can check.
 */
describe('buildDeviceMemoryExtractPayload', () => {
  it('carries no userId at all', () => {
    const payload = buildDeviceMemoryExtractPayload('I like chai', 'Noted.');

    expect(payload).toEqual({ userMessage: 'I like chai', assistantResponse: 'Noted.' });
    expect(payload).not.toHaveProperty('userId');
    expect(Object.keys(JSON.parse(JSON.stringify(payload)))).toEqual([
      'userMessage',
      'assistantResponse',
    ]);
  });

  it('is read by the same response parser as the account route', () => {
    // One reader for both halves: the route answers `{memories:[{content,category}]}`
    // whether it stored them or not.
    const memories = readExtractedMemories({
      success: true,
      scope: 'device',
      stored: false,
      memories: [{ content: 'Prefers Hindi answers', category: 'preference' }],
    });

    expect(memories).toEqual([{ content: 'Prefers Hindi answers', category: 'preference' }]);
  });

  it('reads nothing out of a failed extraction', () => {
    expect(readExtractedMemories({ success: true, extracted: 0, memories: [] })).toEqual([]);
    expect(readExtractedMemories(null)).toEqual([]);
  });
});

describe('readExtractedMemories', () => {
  it('reads the memories the route returns', () => {
    const memories = readExtractedMemories({
      success: true,
      extracted: 2,
      memories: [
        { content: 'prefers chai over coffee', category: 'preference' },
        { content: 'works as a software engineer', category: 'fact' },
      ],
    });

    expect(memories).toEqual([
      { content: 'prefers chai over coffee', category: 'preference' },
      { content: 'works as a software engineer', category: 'fact' },
    ]);
  });

  it('normalises the server category casing', () => {
    expect(readExtractedMemories({ memories: [{ content: 'likes tea', category: 'PREFERENCE' }] })).toEqual([
      { content: 'likes tea', category: 'preference' },
    ]);
  });

  it('treats a category the local store does not know as a plain fact', () => {
    const cases = [{ content: 'a', category: 'CONVERSATION' }, { content: 'b' }, { content: 'c', category: 42 }];

    expect(readExtractedMemories({ memories: cases }).map(m => m.category)).toEqual(['fact', 'fact', 'fact']);
  });

  it('returns nothing for the old count-only response', () => {
    // `{extracted: 3}` used to be the whole body; a bare count must not be
    // mistaken for memories.
    expect(readExtractedMemories({ success: true, extracted: 3 })).toEqual([]);
  });

  it('survives a body that is not an object', () => {
    for (const body of [null, undefined, 'text', 42, { memories: 'nope' }, { memories: {} }]) {
      expect(readExtractedMemories(body)).toEqual([]);
    }
  });

  it('drops entries with no usable content', () => {
    const memories = readExtractedMemories({
      memories: [
        { content: '   ', category: 'fact' },
        { content: 12, category: 'fact' },
        null,
        'string',
        { content: 'kept', category: 'skill' },
      ],
    });

    expect(memories).toEqual([{ content: 'kept', category: 'skill' }]);
  });

  it('caps length and duplicate work before anything reaches IndexedDB', () => {
    const long = 'x'.repeat(400);
    const memories = readExtractedMemories({
      memories: [{ content: long, category: 'fact' }, { content: long, category: 'FACT' }],
    });

    expect(memories).toHaveLength(1);
    expect(memories[0].content).toHaveLength(120);
  });

  it('keeps a bounded number of memories per turn', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ content: `memory ${i}`, category: 'fact' }));

    expect(readExtractedMemories({ memories: many })).toHaveLength(20);
  });
});
