/**
 * When a reply has nothing to show.
 *
 * The bug this exists to stop: an assistant turn that ends with no text, no
 * image and no video was still finalised as a successful answer. The user got
 * an empty bubble with a row of action buttons under it — and, because a
 * `sources` event had arrived, a citation for an answer that was never
 * written. That reads as the product being broken rather than the request
 * failing, which is a worse outcome than an honest error.
 *
 * A reply can legitimately produce no prose and still be finished:
 *
 *   • it generated an image    — the image is the answer
 *   • it played a video        — the player card is the answer
 *   • a widget is attached     — the chart/clock/code card is the answer
 *   • it uses a tool the UI cannot show, and says so in its own words
 *
 * Anything else is an empty turn, and an empty turn is a failure.
 */

import type { Message } from './types';

/** The subset of a message that decides whether it has anything to render. */
export type AnswerShape = Pick<
  Message,
  'role' | 'content' | 'imageUrl' | 'video' | 'videoSearch' | 'failed'
>;

/**
 * True when a reply carries something the reader can actually see.
 *
 * Deliberately strict about prose: whitespace, a lone bullet, or a bare
 * "..." all count as nothing, because those are the shapes a stalled stream
 * leaves behind.
 *
 * `widgetIntent` is deliberately NOT one of the escape hatches. Widgets are
 * inferred from the reply text (`inferWidgetsFromReply`), so an intent with no
 * content renders an empty card frame — a second way of showing nothing.
 */
export function hasVisibleAnswer(message: AnswerShape): boolean {
  if (message.role !== 'assistant') return true;

  if (message.imageUrl) return true;
  if (message.video) return true;
  if (message.videoSearch) return true;

  // Text that is only punctuation/markdown furniture is not an answer.
  const prose = stripMarkupFurniture(message.content);
  return prose.length > 0;
}

/**
 * The message body without anything that would render as nothing: whitespace,
 * horizontal rules, empty list markers, stray emphasis markers.
 */
function stripMarkupFurniture(content: string): string {
  // A code block is content; everything else is furniture. Replace each fence
  // with a sentinel so the cleanup below cannot delete it, then restore.
  const fences: string[] = [];
  let text = content.replace(/```[\s\S]*?```/g, (block) => {
    fences.push(block);
    return '\u0000CODE\u0000';
  });

  text = text
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, '') // ---, ***, ___ rules
    .replace(/^\s*(?:[-*+]|\d+\.)\s*$/gm, '') // empty list items
    .replace(/\.{2,}|\u2026/g, '') // "..." and "…" are not prose
    .replace(/[\s*_`~>#|\-]/g, '') // whitespace and inline furniture
    .trim();

  return text.replace(/\u0000CODE\u0000/g, 'x');
}

/**
 * The sentence to store in place of an empty turn.
 *
 * Written to be true without knowing why the backend produced nothing. It does
 * not claim a network problem, because an empty stream is equally consistent
 * with a model returning nothing, a tool failing silently, or the route losing
 * the final event. It offers the one action that is known to help.
 */
export const EMPTY_REPLY_MESSAGE =
  "SOHAM didn't return an answer for that one — the reply came back empty. Try again, or rephrase the question.";

/**
 * Turn an empty successful turn into an honest failed one.
 *
 * Returns `undefined` when the message already renders something, so callers
 * can spread the result: `{...emptyReplyPatch(message)}`.
 */
export function emptyReplyPatch(
  message: AnswerShape,
): { content: string; failed: true; sources?: undefined } | undefined {
  if (hasVisibleAnswer(message)) return undefined;
  return {
    content: EMPTY_REPLY_MESSAGE,
    failed: true,
    // Citations for an answer that does not exist are worse than none: they
    // suggest the reply was written and merely hidden.
    sources: undefined,
  };
}
