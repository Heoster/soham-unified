/**
 * Which URLs we are willing to ask someone else to fetch.
 *
 * ── The problem this closes ─────────────────────────────────────────────────
 *
 * Page reading does not fetch the user's URL from this server. It asks Jina
 * Reader (`https://r.jina.ai/<url>`) and falls back to Firecrawl, and those
 * services fetch from *their* network position. That removes the classic SSRF —
 * our metadata service is not reachable from theirs — but it does not remove
 * the reason SSRF matters:
 *
 *   • we would be lending our API key to an SSRF proxy pointed at someone's
 *     private network, which is how a "reader" feature becomes a scan tool;
 *   • whatever comes back is injected into a prompt as trusted page text, so
 *     intranet content returned by a redirect would be laundered into an answer;
 *   • `file://` and friends have no business arriving at a remote fetcher at all;
 *   • a two-gigabyte "page" costs us the memory to buffer it.
 *
 * So the rule is applied *before* the URL leaves this process: public unicast
 * host, http/https only, no credentials in the URL, a conventional port, and a
 * byte cap on whatever comes back.
 *
 * ── What it does not do ─────────────────────────────────────────────────────
 *
 * It is not a sandbox. The third-party reader follows redirects on its own, so a
 * public URL that 302s to `10.0.0.5` is still followed — by them, not by us, and
 * the result is page text, not a socket we hold. When a direct fetch is added
 * later, use `fetchPublicUrl()` here: it re-checks every redirect hop on our side.
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export type UrlRefusalCode =
  | 'INVALID_URL'
  | 'BLOCKED_SCHEME'
  | 'CREDENTIALS_IN_URL'
  | 'BAD_PORT'
  | 'BLOCKED_HOST'
  | 'RESOLUTION_FAILED';

export interface UrlRefusal {
  ok: false;
  code: UrlRefusalCode;
  /** Written to be read by a model or a user, not just logged. */
  message: string;
}

export type UrlVerdict = { ok: true; url: URL } | UrlRefusal;

export interface UrlGuardOptions {
  /** Injected in tests; defaults to a real DNS lookup. */
  resolve?: (host: string) => Promise<string[]>;
  /** Self-hosted installs that legitimately read an intranet page. */
  allowPrivate?: boolean;
}

const PRIVATE_V4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

/** True for anything that is not a public unicast address. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);

  if (family === 4) {
    const value = ipv4ToInt(address);
    if (value === null) return true;
    return PRIVATE_V4.some(([base, bits]) => {
      const network = ipv4ToInt(base);
      if (network === null) return false;
      const mask = bits === 0 ? 0 : (2 ** 32 - 2 ** (32 - bits)) >>> 0;
      return (value & mask) === (network & mask);
    });
  }

  if (family === 6) {
    const normalised = address.toLowerCase();
    if (normalised === '::' || normalised === '::1') return true;
    if (/^f[cd]/.test(normalised)) return true; // unique-local fc00::/7
    if (/^fe[89ab]/.test(normalised)) return true; // link-local fe80::/10
    const mapped = normalised.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return false;
  }

  // Not an IP at all: only IPs are passed here.
  return true;
}

/**
 * Names that are private by convention, before DNS is even consulted.
 *
 * `.internal` is reserved and `metadata.google.internal` is the documented GCP
 * metadata name; `metadata` and `instance-data` are the AWS/Azure shortcuts.
 */
const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'kubernetes.default',
  'host.docker.internal',
]);

const ALLOWED_PORTS = new Set(['', '80', '443']);

async function defaultResolve(host: string): Promise<string[]> {
  const records = await dnsLookup(host, { all: true, verbatim: true });
  return records.map(record => record.address);
}

/**
 * Validate a URL that is about to be handed to a remote fetcher.
 *
 * Returns a verdict rather than throwing: a refusal is an ordinary outcome of a
 * user pasting an internal address, and the caller needs the sentence to show.
 */
export async function checkOutboundUrl(raw: string, options: UrlGuardOptions = {}): Promise<UrlVerdict> {
  let url: URL;
  try {
    url = new URL(String(raw).trim());
  } catch {
    return { ok: false, code: 'INVALID_URL', message: 'That is not a valid absolute URL.' };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, code: 'BLOCKED_SCHEME', message: 'Only http and https pages can be read.' };
  }
  if (url.username || url.password) {
    return { ok: false, code: 'CREDENTIALS_IN_URL', message: 'A URL with embedded credentials is refused.' };
  }
  if (!ALLOWED_PORTS.has(url.port)) {
    return { ok: false, code: 'BAD_PORT', message: `Port ${url.port} is not allowed for page reading.` };
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return { ok: false, code: 'INVALID_URL', message: 'That URL has no host.' };

  if (!options.allowPrivate) {
    if (BLOCKED_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
      return { ok: false, code: 'BLOCKED_HOST', message: 'That host is on a private network and cannot be read.' };
    }

    if (isIP(host)) {
      if (isPrivateAddress(host)) {
        return { ok: false, code: 'BLOCKED_HOST', message: 'Private and link-local addresses cannot be read.' };
      }
      return { ok: true, url };
    }

    const resolve = options.resolve ?? defaultResolve;
    let addresses: string[];
    try {
      addresses = await resolve(host);
    } catch {
      return { ok: false, code: 'RESOLUTION_FAILED', message: `Could not resolve ${host}.` };
    }
    if (addresses.length === 0) {
      return { ok: false, code: 'RESOLUTION_FAILED', message: `Could not resolve ${host}.` };
    }
    if (addresses.some(address => isPrivateAddress(address))) {
      return { ok: false, code: 'BLOCKED_HOST', message: `${host} resolves to a private address, which is refused.` };
    }
  }

  return { ok: true, url };
}

/** Throw-on-refusal form, for call sites where a bad URL is a programming error. */
export async function assertPublicUrl(raw: string, options: UrlGuardOptions = {}): Promise<URL> {
  const verdict = await checkOutboundUrl(raw, options);
  if (!verdict.ok) throw new Error(`${verdict.code}: ${verdict.message}`);
  return verdict.url;
}

/**
 * Read a response body, refusing to buffer more than `maxBytes`.
 *
 * `await res.text()` on a hostile page is an unbounded allocation: a reader
 * service can answer with hundreds of megabytes, and the whole process pays for
 * it. The cap counts decoded characters, which is what actually lands in memory.
 */
export async function readTextCapped(response: Response, maxBytes = 1_000_000): Promise<string> {
  if (!response.body) return '';

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;

  try {
    while (bytes < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value?.byteLength ?? 0;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    // Stop the transfer; we have what we came for.
    try { await reader.cancel(); } catch { /* already closed */ }
  }

  return text;
}

/**
 * Fetch a public URL from *this* process, re-validating every redirect hop.
 *
 * Not used by the page readers today (they delegate to Jina/Firecrawl), but this
 * is the only shape a direct fetch may take: a validated URL, redirects handled
 * by hand, and each hop checked before it is followed — otherwise a public host
 * can bounce us into `169.254.169.254` after the first check passed.
 */
export async function fetchPublicUrl(
  raw: string,
  init: RequestInit = {},
  options: UrlGuardOptions & { maxRedirects?: number; timeoutMs?: number } = {},
): Promise<Response> {
  const maxRedirects = options.maxRedirects ?? 3;
  let current = await assertPublicUrl(raw, options);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const response = await fetch(current, {
      ...init,
      redirect: 'manual',
      signal: init.signal ?? AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });

    const location = response.headers.get('location');
    const redirects = response.status >= 300 && response.status < 400 && location;
    if (!redirects) return response;

    // Drain the redirect body so the socket is released.
    try { await response.body?.cancel(); } catch { /* nothing to drain */ }
    current = await assertPublicUrl(new URL(location, current).toString(), options);
  }

  throw new Error('TOO_MANY_REDIRECTS: the page redirected more than three times.');
}
