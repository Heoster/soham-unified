/**
 * Message order: a question must never sort below its own answer.
 *
 * `addMessage` stamped `new Date().toISOString()` at call time, and the
 * assistant placeholder is added a few synchronous lines after the user's
 * message — so in practice the two landed on the **same millisecond**. Messages
 * are read back sorted by `createdAt` alone, which left the order of a turn to
 * the tie-break: exported transcripts show whole conversations rendering
 * answer-first, and a reload can swap a turn around.
 *
 * The hook itself needs React and IndexedDB; the clock it stamps with is a plain
 * function, so that is what is tested here.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { __resetMessageClockForTests, nextMessageTimestamp } from './use-chat-history';

describe('nextMessageTimestamp', () => {
  beforeEach(() => {
    __resetMessageClockForTests();
  });

  it('never repeats a stamp, even inside one millisecond', () => {
    const first = nextMessageTimestamp(1_700_000_000_000);
    const second = nextMessageTimestamp(1_700_000_000_000);
    expect(first).toBe('2023-11-14T22:13:20.000Z');
    expect(second).toBe('2023-11-14T22:13:20.001Z');
    expect(new Date(second).getTime()).toBeGreaterThan(new Date(first).getTime());
  });

  it('keeps moving forward through a burst', () => {
    const stamps = Array.from({ length: 25 }, () => nextMessageTimestamp(1_700_000_000_000));
    const times = stamps.map(s => new Date(s).getTime());
    for (let i = 1; i < times.length; i++) {
      expect(times[i]).toBeGreaterThan(times[i - 1]);
    }
  });

  it('does not go backwards when the device clock does', () => {
    const later = nextMessageTimestamp(1_700_000_000_500);
    // A clock correction, an NTP step, or a user changing the time by hand.
    const earlier = nextMessageTimestamp(1_700_000_000_000);
    expect(new Date(earlier).getTime()).toBeGreaterThan(new Date(later).getTime());
  });

  it('still follows a clock that jumps far ahead', () => {
    nextMessageTimestamp(1_700_000_000_000);
    const jumped = nextMessageTimestamp(1_700_000_900_000);
    expect(new Date(jumped).getTime()).toBe(1_700_000_900_000);
  });

  it('defaults to now when no clock is supplied', () => {
    const before = Date.now();
    const stamp = new Date(nextMessageTimestamp()).getTime();
    const after = Date.now();
    expect(stamp).toBeGreaterThanOrEqual(before);
    expect(stamp).toBeLessThanOrEqual(after + 1);
  });
});
