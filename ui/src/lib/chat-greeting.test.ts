import {describe, it, expect} from 'vitest';
import {greetingForHour, FORBIDDEN_GREETINGS} from './chat-greeting';

/**
 * The empty chat opened with "Good Night, Harsh" at 9pm. That is a farewell
 * used as a greeting. These tests exist so the next person to touch the greeting
 * cannot reintroduce it, and so the hour boundaries are pinned rather than
 * assumed.
 */

const ALL_HOURS = Array.from({length: 24}, (_, h) => h);

describe('greetingForHour', () => {
  it('never returns a farewell', () => {
    for (const hour of ALL_HOURS) {
      const greeting = greetingForHour(hour);
      expect(FORBIDDEN_GREETINGS).not.toContain(greeting);
      expect(greeting.toLowerCase()).not.toContain('goodnight');
    }
  });

  it('returns a non-empty greeting at every hour', () => {
    for (const hour of ALL_HOURS) {
      const greeting = greetingForHour(hour);
      expect(typeof greeting).toBe('string');
      expect(greeting.trim().length).toBeGreaterThan(0);
    }
  });

  it('says good morning in the morning', () => {
    expect(greetingForHour(5)).toBe('Good morning');
    expect(greetingForHour(9)).toBe('Good morning');
    expect(greetingForHour(11)).toBe('Good morning');
  });

  it('says good afternoon after midday', () => {
    expect(greetingForHour(12)).toBe('Good afternoon');
    expect(greetingForHour(16)).toBe('Good afternoon');
  });

  it('says good evening in the evening', () => {
    expect(greetingForHour(17)).toBe('Good evening');
    expect(greetingForHour(20)).toBe('Good evening');
  });

  it('does not say good night in the evening — the bug that started this', () => {
    for (let hour = 21; hour <= 23; hour++) {
      expect(greetingForHour(hour)).not.toBe('Good Night');
    }
  });

  it('covers the small hours with a greeting, not a farewell', () => {
    expect(greetingForHour(0)).toBe('Still up');
    expect(greetingForHour(3)).toBe('Still up');
    expect(greetingForHour(4)).toBe('Working late');
    expect(greetingForHour(21)).toBe('Working late');
    expect(greetingForHour(23)).toBe('Working late');
  });

  it('falls back to a neutral hello for a clock that has not synced', () => {
    expect(greetingForHour(NaN)).toBe('Hello');
    expect(greetingForHour(Infinity)).toBe('Hello');
    expect(greetingForHour(-1)).toBe('Hello');
    expect(greetingForHour(24)).toBe('Hello');
  });

  it('never shouts — a name follows the comma, so only the first word is capitalised', () => {
    for (const hour of ALL_HOURS) {
      const greeting = greetingForHour(hour);
      // Every word after the first must be lowercase: "Still up", not "Still Up".
      const rest = greeting.split(' ').slice(1);
      for (const word of rest) {
        expect(word).toBe(word.toLowerCase());
      }
    }
  });
});
