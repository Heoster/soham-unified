/**
 * Making an attached image actually visible to the model.
 *
 * ── What was wrong ────────────────────────────────────────────────────────────
 *
 * The composer sent attachments to `/chat/stream` as `{name, type, sizeBytes}`,
 * with a comment explaining that "the raw image data stays in the browser".
 * That comment described an intention that the rest of the system never shared:
 * the backend's handler destructures `{message, settings}` and nothing else, so
 * `attachments` was dropped on arrival and no bytes — nor even a description —
 * ever reached the model.
 *
 * The visible result was the report that started this work: attach a photo, ask
 * about it, get a reply that ignores it. The thumbnail renders because the data
 * URL is in the browser; the answer does not, because the model was never shown
 * anything. "What is in this image?" was answered from the filename alone.
 *
 * ── The fix ───────────────────────────────────────────────────────────────────
 *
 * The repo already has a working vision path: `/api/ai/image-solver` sends an
 * image and a prompt to Gemini 2.5 Flash and returns `recognizedContent` plus a
 * `solution`. That is a reading of the image, in text, which is exactly the
 * currency the chat backend accepts.
 *
 * So on send, each attached image is read once, and its reading is folded into
 * the message above the user's question — the same shape `chat-files.ts` uses
 * for extracted text and `chat-pdf.ts` uses for documents. The user's question
 * stays last, which is what the model answers.
 *
 * ── Why not send the bytes to `/chat/stream` ──────────────────────────────────
 *
 * Because the backend would ignore them. Until it accepts multimodal content,
 * the text reading is the only channel that works end to end. If the backend
 * later grows image support, this module is the one place to change.
 */

import type {MessageAttachment} from '@/lib/types';
import { authedFetch } from '@/lib/client-authed-fetch';

/** The vision route's own cap. Anything larger is rejected before it is sent. */
export const MAX_VISION_BYTES = 5 * 1024 * 1024;

/**
 * What was asked about an image when the user typed nothing else.
 *
 * `general` makes the solver describe the image; the prompt asks it to be
 * thorough because this text is the model's only view of the picture.
 */
export const DEFAULT_IMAGE_PROMPT =
  'Describe this image precisely and completely: the subject, any text, ' +
  'numbers, layout, colours and anything unusual. Transcribe visible text exactly.';

export type ImageReading = {
  /** Matches `MessageAttachment.id`, so a failed read is attributable. */
  id: string;
  name: string;
  /** What the vision model saw. */
  recognizedContent: string;
  /** Its answer/explanation — for a screenshot with a question in it, this is the answer. */
  solution: string;
};

/**
 * Rough byte size of a base64 data URL.
 *
 * The route measures the same way; measuring here means a 6 MB photo fails
 * fast, in the composer, instead of after a round trip.
 */
export function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return 0;
  return Math.floor((dataUrl.length - comma - 1) * 0.75);
}

/**
 * True when this attachment is an image the vision route can read.
 *
 * GIFs are excluded deliberately: `fileToAttachment` keeps them at full size
 * rather than re-encoding, so they routinely exceed the route's cap, and an
 * animated GIF's first frame is rarely what the user meant anyway.
 */
export function isReadableImage(attachment: MessageAttachment): boolean {
  if (!attachment.type.startsWith('image/')) return false;
  if (attachment.type === 'image/gif') return false;
  if (!attachment.dataUrl.startsWith('data:image/')) return false;
  return dataUrlBytes(attachment.dataUrl) <= MAX_VISION_BYTES;
}

/**
 * Read one image with the vision model.
 *
 * `question` is passed as the problem statement so a user who asks "what does
 * this error say?" gets that answered, rather than a generic description they
 * then have to ask about again.
 */
export async function readImage(
  attachment: MessageAttachment,
  question?: string,
  signal?: AbortSignal,
): Promise<ImageReading | {error: string}> {
  try {
    const response = await authedFetch('/api/ai/image-solver', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        imageDataUri: attachment.dataUrl,
        problemType: 'general',
        preferredModel: 'gemini-2.5-flash',
        // Not part of the route's current contract; carried so the reading
        // answers what was actually asked if the route starts honouring it.
        question,
      }),
      signal,
    });

    const body = (await response.json().catch(() => null)) as
      | {recognizedContent?: unknown; solution?: unknown; isSolvable?: unknown; error?: unknown}
      | null;

    if (!response.ok) {
      const message =
        typeof body?.error === 'string' && body.error.trim()
          ? body.error.trim()
          : 'The image could not be read.';
      return {error: message};
    }

    const recognizedContent =
      typeof body?.recognizedContent === 'string' ? body.recognizedContent.trim() : '';
    const solution = typeof body?.solution === 'string' ? body.solution.trim() : '';

    /*
     * The flow reports its own failures as a 200 with a marker string rather
     * than an error status, so a successful HTTP response is not proof the
     * image was seen. Both of these mean "nothing was read".
     */
    if (!recognizedContent && !solution) {
      return {error: 'The image could not be read.'};
    }
    if (recognizedContent === 'Unable to process image') {
      return {error: solution || 'The image could not be read.'};
    }

    return {id: attachment.id, name: attachment.name, recognizedContent, solution};
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return {error: 'Reading the image was cancelled.'};
    }
    return {
      error:
        error instanceof Error
          ? error.message
          : 'The image could not be read. Check your connection and try again.',
    };
  }
}

/** Cap on how much of one image's reading travels in a message. */
export const MAX_IMAGE_READING_CHARS = 6_000;

/**
 * The prompt block for one image.
 *
 * Labelled with the filename so a reply can say "in `screenshot.png`" and so a
 * message carrying two images keeps them apart. The body deliberately does not
 * repeat the image back as markdown — the user can already see it.
 */
export function describeImageForPrompt(reading: ImageReading): string {
  const seen = reading.recognizedContent;
  const answer = reading.solution;

  // When the two say the same thing (the common case for a description) print
  // it once rather than twice under two headings.
  const duplicative = answer && seen && (answer.includes(seen) || seen.includes(answer));

  const parts = [`--- Attached image: ${reading.name}`];
  if (seen) parts.push(`Visible content: ${seen}`);
  if (answer && !duplicative) parts.push(`Reading: ${answer}`);

  const block = parts.join('\n');
  return block.length > MAX_IMAGE_READING_CHARS
    ? `${block.slice(0, MAX_IMAGE_READING_CHARS)}\n[truncated: only the beginning of this image's reading is included]`
    : block;
}

/** Join several readings into the one block that goes above the user's text. */
export function describeImagesForPrompt(readings: ImageReading[]): string {
  return readings.map(describeImageForPrompt).filter(Boolean).join('\n\n');
}
