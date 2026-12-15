/**
 * chat-greeting — the salutation at the top of an empty chat.
 *
 * Small enough to have lived inline for a year, and it was wrong for a year
 * because nothing could test it: at 9pm IST the chat opened with "Good Night,
 * Harsh", which is something you say on the way out of a room, not on the way
 * into one. A user read it as the app telling them to go to bed.
 *
 * The rule is that every branch has to work as a *hello*. Night gets no fixed
 * greeting phrase in English that does that ("Good night" is a farewell), so the
 * late hours borrow two that do.
 */

/** Hour is 0–23 on SOHAM's own IST clock, not the device's. */
export function greetingForHour(hour: number): string {
  // A clock that has not synced yet can hand us NaN. "Hello" is never wrong;
  // guessing the time of day from a broken clock is.
  if (!Number.isFinite(hour)) return 'Hello';

  const h = Math.floor(hour);
  if (h < 0 || h > 23) return 'Hello';

  if (h < 4) return 'Still up';
  if (h < 5) return 'Working late';
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  if (h < 21) return 'Good evening';
  return 'Working late';
}

/**
 * Greetings that must never be produced, kept as data so the reason survives in
 * the repository rather than in a commit message.
 */
export const FORBIDDEN_GREETINGS = ['Good night', 'Good Night'] as const;
