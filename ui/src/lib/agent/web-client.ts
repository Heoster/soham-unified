/**
 * The browser half of `web_read`.
 *
 * The reading itself happens in `/api/agent/fetch`, because a model-supplied URL
 * must be fetched from a position we control and can guard (see `lib/agent-web.ts`).
 * This file only adds the things a browser needs: a timeout, a shape check, and
 * the rule that a failed read is a value, not an exception.
 */

import type { PageRead } from './types';

const READ_TIMEOUT_MS = 15_000;

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** Validate the endpoint's reply. Unknown fields are dropped, not trusted. */
export function parsePageRead(body: unknown, requestedUrl: string): PageRead {
  if (!body || typeof body !== 'object') {
    return { ok: false, url: requestedUrl, text: '', error: 'The reader returned nothing usable.' };
  }

  const raw = body as Record<string, unknown>;
  if (raw.ok === false) {
    return { ok: false, url: requestedUrl, text: '', error: asString(raw.error) ?? 'The page could not be read.' };
  }

  const text = asString(raw.text) ?? '';
  return {
    ok: true,
    url: requestedUrl,
    finalUrl: asString(raw.finalUrl),
    title: asString(raw.title),
    text,
    truncated: raw.truncated === true,
  };
}

export async function fetchPage(url: string, signal?: AbortSignal): Promise<PageRead> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);

  try {
    const response = await fetch('/api/agent/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ url }),
      signal: controller.signal,
    });

    if (response.status === 429) {
      return { ok: false, url, text: '', error: 'Too many page reads in a minute. Wait, or use web_search.' };
    }
    if (!response.ok) {
      return { ok: false, url, text: '', error: `The reader answered HTTP ${response.status}.` };
    }

    return parsePageRead(await response.json(), url);
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError';
    return {
      ok: false,
      url,
      text: '',
      error: aborted ? 'The page took too long to answer.' : 'The page could not be reached.',
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
