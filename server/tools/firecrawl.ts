/**
 * Firecrawl, one client for the whole backend.
 * ════════════════════════════════════════════════════════════════════════════
 *
 * Three call sites (YouTube playback, page reading, the health probe) each
 * hard-coded `https://api.firecrawl.dev/v1/scrape`. On 2026-12-21 the Render log
 * showed every one of them answering
 *
 *     {"msg":"[YouTubePlay] Firecrawl failed","error":"Firecrawl HTTP 410"}
 *
 * 410 Gone is the API saying the *endpoint* no longer exists, not that the key
 * or the URL is bad. The fallback reader was therefore dead, and combined with
 * Jina timing out at 12 s, every "play X" and every page read failed.
 *
 * So: try the current version first, fall back to the older one, remember which
 * answered for the rest of the process, and report the version in the error so
 * the next deprecation is a log line rather than a mystery.
 *
 *   FIRECRAWL_API_VERSION=1|2   pin a version (skips negotiation)
 */

import { logger } from '../utils/logger';
import { checkOutboundUrl } from './url-safety';

/** Newest first. Negotiation walks this list once per process. */
const VERSIONS = ['2', '1'] as const;
type Version = (typeof VERSIONS)[number];

/** Set once a version answers; a 410/404 on it re-opens negotiation. */
let workingVersion: Version | null = null;

/** Test hook: forget which version worked. */
export function __resetFirecrawlVersionForTests(): void {
  workingVersion = null;
}

export interface FirecrawlOptions {
  /** Keep only the article body. The YouTube search page needs the whole thing. */
  onlyMainContent?: boolean;
  /** Firecrawl-side timeout in ms (its own work), not the socket timeout. */
  timeoutMs?: number;
  /** Abort the request after this many ms. */
  signalMs?: number;
}

export interface FirecrawlResult {
  ok: boolean;
  /** Empty string on failure — always present so callers can `?? ''` nothing. */
  markdown: string;
  /** HTTP status of the last attempt, when there was one. */
  status?: number;
  /** Which API version produced the text. */
  version?: Version;
  error?: string;
}

/** A status that means "this endpoint is not there any more" rather than "no". */
function isRetiredEndpoint(status: number): boolean {
  return status === 404 || status === 405 || status === 410;
}

function pinnedVersion(): Version | null {
  const raw = process.env.FIRECRAWL_API_VERSION?.trim();
  return raw === '1' || raw === '2' ? raw : null;
}

async function attempt(
  url: string,
  version: Version,
  key: string,
  options: FirecrawlOptions,
): Promise<{ ok: boolean; status: number; markdown: string }> {
  const response = await fetch(`https://api.firecrawl.dev/v${version}/scrape`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      url,
      formats: ['markdown'],
      onlyMainContent: options.onlyMainContent ?? true,
      timeout: options.timeoutMs ?? 8000,
    }),
    signal: AbortSignal.timeout(options.signalMs ?? 9000),
  });

  if (!response.ok) return { ok: false, status: response.status, markdown: '' };

  const body = (await response.json().catch(() => null)) as
    | { success?: boolean; data?: { markdown?: string; content?: string } }
    | null;
  // v1 and v2 both answer `{ success, data: { markdown } }`; older payloads put
  // the text in `content`, and a few integrations still return a bare string.
  const markdown = String(body?.data?.markdown ?? body?.data?.content ?? '').trim();
  return { ok: true, status: response.status, markdown };
}

/**
 * Scrape a URL to markdown. Never throws: a dead reader must not take the
 * caller down with it.
 */
export async function firecrawlScrape(url: string, options: FirecrawlOptions = {}): Promise<FirecrawlResult> {
  /*
   * The target is checked here as well as in the reader, because this function
   * is called directly by YouTube playback with a URL built from user input.
   * Firecrawl fetches from its own network, so handing it a private address
   * would use a paid third party as our SSRF proxy.
   */
  const verdict = await checkOutboundUrl(url);
  if (!verdict.ok) {
    return { ok: false, markdown: '', error: `Refused: ${verdict.message}` };
  }

  const key = process.env.FIRECRAWL_API_KEY?.trim();
  if (!key) return { ok: false, markdown: '', error: 'FIRECRAWL_API_KEY is not configured' };

  const pin = pinnedVersion();
  const order: Version[] = pin ? [pin] : workingVersion ? [workingVersion, ...VERSIONS.filter(v => v !== workingVersion)] : [...VERSIONS];

  let lastStatus: number | undefined;
  for (const version of order) {
    try {
      const result = await attempt(url, version, key, options);
      lastStatus = result.status;
      if (result.ok && result.markdown.length >= 40) {
        if (workingVersion !== version) {
          logger.info('[Firecrawl] using API version', { version, previous: workingVersion });
          workingVersion = version;
        }
        return { ok: true, markdown: result.markdown, status: result.status, version };
      }
      if (result.ok) {
        // Answered, but with nothing usable — another version will not help.
        return { ok: false, markdown: '', status: result.status, version, error: 'Firecrawl returned an empty page' };
      }
      if (!isRetiredEndpoint(result.status)) {
        // 401/402/429 are about the key or the plan, not the version.
        return { ok: false, markdown: '', status: result.status, version, error: `Firecrawl HTTP ${result.status}` };
      }
      logger.warn('[Firecrawl] endpoint retired, trying an older version', {
        version,
        status: result.status,
      });
      if (workingVersion === version) workingVersion = null;
    } catch (error) {
      return {
        ok: false,
        markdown: '',
        status: lastStatus,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return { ok: false, markdown: '', status: lastStatus, error: `Firecrawl HTTP ${lastStatus ?? 'unavailable'}` };
}

/** Markdown or throw — for callers whose contract is "I need the page". */
export async function firecrawlMarkdown(url: string, options: FirecrawlOptions = {}): Promise<string> {
  const result = await firecrawlScrape(url, options);
  if (!result.ok) {
    throw new Error(result.error ?? 'Firecrawl failed');
  }
  return result.markdown;
}
