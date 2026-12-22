/**
 * Page Reader — fetch the readable content of a web page.
 *
 * Used after search: SOHAM shouldn't answer from snippets alone, so the
 * top result pages are read and injected as context (with citations).
 *
 * Priority (standing rule): Jina Reader is PRIMARY — Firecrawl is the
 * fallback only. r.jina.ai works without a key (rate-limited); a key raises
 * the limits (JINA_API_KEY). Firecrawl needs FIRECRAWL_API_KEY.
 */

import { firecrawlScrape } from './firecrawl';
import { checkOutboundUrl, readTextCapped, type UrlRefusal } from './url-safety';

const JINA_ACCEPT_TEXT = 'text/plain';

function capText(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : text.slice(0, maxChars).trimEnd() + '…';
}

/** Jina Reader — https://r.jina.ai/<url> */
export async function readWithJina(url: string): Promise<string> {
  const key = process.env.JINA_API_KEY;
  const res = await fetch(`https://r.jina.ai/${url}`, {
    method: 'GET',
    headers: {
      Accept: JINA_ACCEPT_TEXT,
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) return '';
  // Capped: a hostile "page" must not be able to make us buffer a gigabyte.
  return (await readTextCapped(res, 400_000)).trim();
}

/**
 * Firecrawl scrape.
 *
 * The API version is negotiated in `tools/firecrawl.ts` — this used to hard-code
 * `/v1/scrape`, which answered 410 Gone in production and silently disabled the
 * fallback reader.
 */
export async function readWithFirecrawl(url: string): Promise<string> {
  const result = await firecrawlScrape(url, { onlyMainContent: true, timeoutMs: 8000, signalMs: 9000 });
  return result.markdown;
}

export interface PageReadResult {
  text: string;
  via?: 'jina' | 'firecrawl';
  /**
   * Set when the URL was refused before any reader was asked to fetch it —
   * private host, metadata endpoint, `file://`. The caller shows this sentence
   * instead of "unreachable", because the two are not the same failure.
   */
  refusal?: UrlRefusal;
}

/**
 * Read a single page. Returns the text plus which reader succeeded,
 * or an empty string when every reader fails (never throws).
 *
 * The URL is validated *before* it is handed to Jina or Firecrawl: those
 * services fetch from their own network, and letting them fetch
 * `http://169.254.169.254/` turns a reading feature into an SSRF proxy run with
 * our key. See `tools/url-safety.ts` for the full reasoning.
 */
export async function readWebPage(url: string, maxChars = 1800): Promise<PageReadResult> {
  if (!/^https?:\/\//i.test(url)) return { text: '' };

  const verdict = await checkOutboundUrl(url);
  if (!verdict.ok) {
    console.warn('[PageReader] refused URL', verdict.code);
    return { text: '', refusal: verdict };
  }
  // Jina Reader for YouTube URLs — reader pages are markdown-friendly
  try {
    const viaJina = capText(await readWithJina(url), maxChars);
    if (viaJina.length >= 80) return { text: viaJina, via: 'jina' };
  } catch { /* try firecrawl */ }
  try {
    const viaFirecrawl = capText(await readWithFirecrawl(url), maxChars);
    if (viaFirecrawl.length >= 80) return { text: viaFirecrawl, via: 'firecrawl' };
  } catch { /* give up */ }
  return { text: '' };
}

/**
 * Read the top N URLs in parallel. Never throws; failures are omitted.
 */
export async function readTopPages(urls: string[], topN = 2, maxChars = 1500): Promise<Array<{ url: string; text: string; via?: 'jina' | 'firecrawl' }>> {
  const candidates = urls.filter(u => /^https?:\/\//i.test(u));
  // Validate first so a refused result does not consume one of the slots.
  const verdicts = await Promise.all(candidates.map(u => checkOutboundUrl(u)));
  const picked = candidates.filter((_, i) => verdicts[i].ok).slice(0, topN);
  const results = await Promise.allSettled(picked.map(u => readWebPage(u, maxChars)));
  return results
    .map((r, i) => ({ url: picked[i], ...(r.status === 'fulfilled' ? r.value : { text: '' }) }))
    .filter(r => r.text.length > 0);
}
