/**
 * POST /api/ai/read-page
 * ════════════════════════════════════════════════════════════════════════════
 * Read one URL and return its readable text.
 *
 * Built for the research workflow service, which needs page text to quote from.
 * It is a thin wrapper around `readWebPage` on purpose: the SSRF guard, the reader
 * ladder and the refusal messages already exist there, and a second path to a
 * remote fetcher is exactly the kind of duplicate that grows a hole.
 *
 * Request:   { url: string, maxChars?: number }
 * Response:  { success: true, url, title, text, chars, via }
 *
 * Failures are named rather than empty:
 *   422 URL_REFUSED     the guard refused the URL (private host, bad port, …)
 *   502 READER_FAILED   every reader failed; the message names them
 *   400 BAD_URL         not an absolute http(s) URL
 */

import type { Request, Response } from 'express';
import { checkOutboundUrl } from '../../tools/url-safety';
import { readWebPage } from '../../tools/page-reader';
import { logger } from '../../utils/logger';

/** Default and ceiling for the returned text. A page is evidence, not a download. */
const DEFAULT_MAX_CHARS = 8_000;
const MAX_MAX_CHARS = 24_000;

export async function readPageHandler(req: Request, res: Response): Promise<void> {
  const startedAt = Date.now();
  res.setHeader('Cache-Control', 'no-store');

  const body = (req.body ?? {}) as Record<string, unknown>;
  const url = typeof body.url === 'string' ? body.url.trim() : '';

  if (!/^https?:\/\//i.test(url)) {
    res.status(400).json({
      success: false,
      error: 'BAD_URL',
      message: 'A "url" starting with http:// or https:// is required.',
      requestId: req.requestId,
    });
    return;
  }

  if (url.length > 2_048) {
    res.status(400).json({
      success: false,
      error: 'BAD_URL',
      message: 'That URL is longer than 2048 characters.',
      requestId: req.requestId,
    });
    return;
  }

  const requested = Number(body.maxChars);
  const maxChars = Number.isFinite(requested)
    ? Math.min(MAX_MAX_CHARS, Math.max(1_000, Math.floor(requested)))
    : DEFAULT_MAX_CHARS;

  // Checked first so a refusal is reported as a refusal, with its own reason,
  // rather than as "the reader failed" after two remote services were tried.
  const verdict = await checkOutboundUrl(url);
  if (!verdict.ok) {
    logger.warn('Page read refused by the URL guard', { code: verdict.code, requestId: req.requestId });
    res.status(422).json({
      success: false,
      error: 'URL_REFUSED',
      code: verdict.code,
      message: verdict.message,
      url,
      requestId: req.requestId,
    });
    return;
  }

  const page = await readWebPage(url, maxChars);

  if (!page.text) {
    const refusal = page.refusal;
    if (refusal) {
      res.status(422).json({
        success: false,
        error: 'URL_REFUSED',
        code: refusal.code,
        message: refusal.message,
        url,
        requestId: req.requestId,
      });
      return;
    }

    /*
     * Every reader failed and none of them said why — that is the ordinary shape
     * of this failure: Jina refuses without a key, Firecrawl is 410 on v1, and the
     * page itself may simply be unreadable. Say that, instead of returning an empty
     * string that a caller has to interpret.
     */
    res.status(502).json({
      success: false,
      error: 'READER_FAILED',
      message:
        'No page reader returned text for this URL. Check JINA_API_KEY and FIRECRAWL_API_KEY on this server; Jina also aborts after about 12 seconds when run without a key.',
      url,
      readers: ['jina', 'firecrawl'],
      elapsedMs: Date.now() - startedAt,
      requestId: req.requestId,
    });
    return;
  }

  res.json({
    success: true,
    url,
    title: extractTitle(page.text) ?? url,
    text: page.text,
    chars: page.text.length,
    via: page.via ?? null,
    elapsedMs: Date.now() - startedAt,
  });
}

/**
 * A title lifted from the reader's markdown, so a citation has something to show.
 *
 * Readers return markdown whose first line is often `# Heading`; some prepend
 * `Title: …`. Falling back to the URL is honest — a guessed title would be a small
 * lie in a report that is otherwise careful about provenance.
 */
function extractTitle(text: string): string | null {
  const head = text.slice(0, 600);

  const heading = head.match(/^\s*#\s+(.+)$/m);
  if (heading) return heading[1].trim().slice(0, 200);

  const labelled = head.match(/^\s*Title:\s*(.+)$/im);
  if (labelled) return labelled[1].trim().slice(0, 200);

  return null;
}
