/**
 * The one backend call the documents page makes.
 *
 * ── Why this is not `streamFromBackend` from the chat panel ───────────────────
 *
 * That function is 230 lines because chat does a great deal besides stream
 * text: it detects widget intents, resolves "play my favourite song" against
 * memory, mounts a video card from a `play` event, and reconciles a chart. None
 * of that belongs on a page whose subject is a PDF.
 *
 * What is shared is the part that matters: the same `/chat/stream` endpoint,
 * the same `sohamFetch` (so the user's token goes with it and a signed-out
 * visitor fails honestly instead of silently becoming anonymous), and the same
 * SSE framing. What is not shared is every branch that would render something
 * unrelated to the document being asked about.
 *
 * ── Why `/chat/stream` at all ─────────────────────────────────────────────────
 *
 * Because document retrieval lives behind it. The backend's orchestrator runs
 * `searchDocuments(userId, message, 4)` on every turn and injects the matching
 * passages as a "Your documents" block before the model is called. There is no
 * separate "ask a document" endpoint to call, and inventing a frontend-side one
 * would mean re-implementing chunking and retrieval in the browser.
 *
 * The consequence, stated plainly because it is a real limitation: the backend
 * searches documents on *every* turn, including turns on this page that are
 * follow-ups about the conversation rather than the files. Scoping that down
 * needs a backend flag, and this page cannot add one. What it can do is be the
 * place those files are managed and the place their answers are read.
 */

import type {Settings} from '@/lib/types';

export type DocumentTurnMeta = {
  modelUsed?: string;
  autoRouted?: boolean;
  responseTime?: string;
  /** Data layers that failed — shown as a quiet note, never as the answer. */
  degradedLayers?: string[];
};

export type DocumentTurnResult = DocumentTurnMeta & {
  error?: string;
  /** True when the user pressed Stop. A partial answer is still worth keeping. */
  aborted?: boolean;
};

interface StreamEvent {
  type: 'status' | 'token' | 'done' | 'error' | 'sources';
  text?: string;
  modelUsed?: string;
  autoRouted?: boolean;
  responseTime?: string;
  degradedLayers?: string[];
}

/**
 * Ask the backend one question and stream the answer back token by token.
 *
 * `onToken` is called with each fragment as it arrives; the caller decides how
 * to render it. Nothing here buffers the whole reply, which is what keeps a
 * 40-second answer from sitting invisible behind a spinner.
 */
export async function streamDocumentAnswer(
  question: string,
  options: {
    settings: Settings;
    history: Array<{role: 'user' | 'assistant'; content: string}>;
    signal: AbortSignal;
    onToken: (token: string) => void;
    onStatus?: (status: string) => void;
  },
): Promise<DocumentTurnResult> {
  const {sohamFetch} = await import('@/lib/soham-fetch');

  let response: Response;
  try {
    response = await sohamFetch(
      '/chat/stream',
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          message: question,
          history: options.history,
          settings: {
            model: options.settings.model,
            tone: options.settings.tone,
            technicalLevel: options.settings.technicalLevel,
          },
        }),
        signal: options.signal,
      },
      /*
       * Signed in is a requirement here, not a preference.
       *
       * Documents are keyed on the caller's uid and the backend refuses a
       * document request without one. Asking anonymously would either 401 or —
       * worse — return a confident answer with no documents behind it, which
       * reads exactly like "your file does not mention that".
       */
      {requireUser: true},
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return {aborted: true};
    }
    return {
      error:
        error instanceof Error
          ? error.message
          : 'Could not reach the server. Check your connection and try again.',
    };
  }

  if (!response.ok || !response.body) {
    /*
     * The status is reported as a code plus a sentence, never as the backend's
     * raw JSON — a body of `{"error":"USER_AUTH_REQUIRED"}` in the chat bubble
     * is not an answer to the user's question.
     */
    if (response.status === 401 || response.status === 403) {
      return {
        error: 'Your session expired. Sign in again to keep asking about your documents.',
      };
    }
    if (response.status === 429) {
      return {error: 'Too many questions at once. Wait a moment and try again.'};
    }
    return {error: `The server could not answer that (HTTP ${response.status}).`};
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let meta: DocumentTurnMeta = {};

  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, {stream: true});
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        let event: StreamEvent;
        try {
          event = JSON.parse(line.slice(6)) as StreamEvent;
        } catch {
          continue; // A malformed frame is not worth failing the whole answer.
        }

        switch (event.type) {
          case 'token':
            if (event.text) options.onToken(event.text);
            break;
          case 'status':
            if (event.text) options.onStatus?.(event.text);
            break;
          case 'done':
            meta = {
              modelUsed: event.modelUsed,
              autoRouted: event.autoRouted,
              responseTime: event.responseTime,
              degradedLayers:
                Array.isArray(event.degradedLayers) && event.degradedLayers.length
                  ? event.degradedLayers.filter(Boolean)
                  : undefined,
            };
            break;
          case 'error':
            return {...meta, error: event.text ?? 'The answer stopped unexpectedly.'};
          case 'sources':
            // Research URLs are a chat feature; a document answer cites the
            // documents the user uploaded, which they can already see.
            break;
        }
      }
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return {...meta, aborted: true};
    }
    throw error;
  } finally {
    reader.releaseLock();
  }

  return meta;
}
