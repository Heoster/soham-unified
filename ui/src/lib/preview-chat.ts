/**
 * Streaming chat for the preview surface (`/preview`).
 *
 * ── Why this is a separate module ────────────────────────────────────────────
 *
 * The production chat screen owns a great deal: widgets, video playback,
 * attachments, memory writes, clock injection. None of that belongs in a
 * preview, and copying it would create a second chat implementation that
 * drifts. This module therefore reuses the *transport* — the same `sohamFetch`
 * client, the same `/chat/stream` endpoint, the same SSE shape — and nothing
 * else. The preview renders tokens; the backend does all of the thinking.
 *
 * ── Identity ─────────────────────────────────────────────────────────────────
 *
 * `requireUser: false` means a signed-out visitor is sent as an anonymous
 * request rather than being refused. The backend degrades that turn (no
 * profile, no server-side history, no memory writes) and answers anyway, which
 * is exactly the behaviour the preview should demonstrate.
 */

import type { SohamApiError } from './soham-fetch';

/** One turn of conversation, as the backend understands it. */
export interface PreviewTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface PreviewStreamOptions {
  message: string;
  /** Earlier turns, oldest first. The backend treats these as context only. */
  history?: PreviewTurn[];
  signal?: AbortSignal;
  onToken: (token: string) => void;
  onStatus?: (status: string) => void;
}

export interface PreviewStreamResult {
  ok: boolean;
  /** Present when `ok` is false — already written for a person to read. */
  error?: string;
  modelUsed?: string;
  /** True when the caller aborted, which is not an error worth showing. */
  aborted?: boolean;
}

/**
 * The SSE frame shapes this preview cares about.
 *
 * The backend emits more (`sources`, `news`, `image`, `video`, `meta`); the
 * preview deliberately ignores the ones it does not render rather than growing
 * a parallel copy of the widget pipeline.
 */
type PreviewEvent =
  | { type: 'token'; text?: string }
  | { type: 'status'; text?: string }
  | { type: 'meta'; modelUsed?: string }
  | { type: 'error'; message?: string; text?: string };

/** Statuses that mean "the answer is still coming", not "something failed". */
function isBenignAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/**
 * Send one message and stream the answer back, token by token.
 *
 * Resolves once the stream ends. A failure never throws: the caller gets
 * `{ok: false, error}` so the surface can show a line of text instead of an
 * unhandled rejection in the console.
 */
export async function streamPreview({
  message,
  history = [],
  signal,
  onToken,
  onStatus,
}: PreviewStreamOptions): Promise<PreviewStreamResult> {
  const { sohamFetch, userMessageFor } = await import('./soham-fetch');

  let response: Response;
  try {
    response = await sohamFetch(
      '/chat/stream',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // `settings.model: 'auto'` is the backend's own default route: it picks
        // a model from the live fallback chain instead of pinning one here.
        body: JSON.stringify({
          message,
          history,
          settings: { model: 'auto', tone: 'casual', technicalLevel: 'intermediate' },
        }),
        signal,
      },
      { requireUser: false },
    );
  } catch (error) {
    if (isBenignAbort(error) || signal?.aborted) return { ok: true, aborted: true };
    return { ok: false, error: userMessageFor(error) };
  }

  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '');
    return {
      ok: false,
      error: detail
        ? `The backend answered ${response.status}. ${detail.slice(0, 200)}`
        : `The backend answered ${response.status}.`,
    };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let modelUsed: string | undefined;
  let failure: string | undefined;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;

        let event: PreviewEvent;
        try {
          event = JSON.parse(line.slice(6)) as PreviewEvent;
        } catch {
          continue; // A partial frame across a chunk boundary; the next read completes it.
        }

        switch (event.type) {
          case 'token':
            if (event.text) onToken(event.text);
            break;
          case 'status':
            if (event.text) onStatus?.(event.text);
            break;
          case 'meta':
            if (event.modelUsed) modelUsed = event.modelUsed;
            break;
          case 'error':
            failure = event.message || event.text || 'The backend could not finish that answer.';
            break;
        }
      }
    }
  } catch (error) {
    if (isBenignAbort(error) || signal?.aborted) return { ok: true, aborted: true, modelUsed };
    return { ok: false, error: userMessageFor(error), modelUsed };
  }

  if (failure) return { ok: false, error: failure, modelUsed };
  return { ok: true, modelUsed };
}

/** Narrow helper so callers can log a typed error without importing the class. */
export function isPreviewApiError(error: unknown): error is SohamApiError {
  return typeof error === 'object' && error !== null && 'code' in error && 'status' in error;
}
