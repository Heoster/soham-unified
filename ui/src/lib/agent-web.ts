/**
 * Server-side helpers for the agent's web and location tools.
 *
 * ── Two jobs that must not happen in a browser ─────────────────────────────
 *
 * 1. **Reading a page.** A model-supplied URL fetched from the browser is
 *    blocked by CORS on most of the web, and doing it client-side would also let
 *    a page read whatever the user's network can reach. So the fetch happens on
 *    the server — which is exactly why it needs a guard.
 *
 * 2. **Knowing where the visitor is.** Only the server sees the request IP, and
 *    only the server can be trusted to coarsen it before it reaches a model.
 *
 * ── The SSRF guard, and what it actually protects ──────────────────────────
 *
 * A model can be talked into calling `web_read` on `http://169.254.169.254/`
 * (cloud metadata) or `http://localhost:8080/admin`. Both are requests *from our
 * server's network position*, which is more privileged than the caller's. So:
 *
 *   • only http/https, no credentials in the URL, no odd ports;
 *   • literal IPs in private/loopback/link-local/CGNAT ranges are refused;
 *   • hostnames are resolved first and refused if *any* answer is private;
 *   • the response is capped in bytes and time, and must be text-ish.
 *
 * It is not a substitute for a sandbox — DNS rebinding against a resolving fetch
 * remains theoretically possible — but it removes the whole obvious class, and
 * the cap means a hostile page cannot be used to exfiltrate a large file.
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

import type { GeoLocation, PageRead } from './agent/types';

export class WebReadError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'invalid-url'
      | 'blocked-host'
      | 'blocked-scheme'
      | 'bad-port'
      | 'timeout'
      | 'too-large'
      | 'http-error'
      | 'not-text',
  ) {
    super(message);
    this.name = 'WebReadError';
  }
}

/* ─── Address classification ──────────────────────────────────────────────── */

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

const PRIVATE_V4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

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
    // Unique-local (fc00::/7), link-local (fe80::/10), and IPv4-mapped forms.
    if (/^f[cd]/.test(normalised)) return true;
    if (/^fe[89ab]/.test(normalised)) return true;
    const mapped = normalised.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return false;
  }

  // Not an IP at all — the caller only passes this an IP.
  return true;
}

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

export interface UrlGuardOptions {
  /** Injected for tests; defaults to a DNS lookup. */
  resolve?: (host: string) => Promise<string[]>;
}

async function defaultResolve(host: string): Promise<string[]> {
  const records = await dnsLookup(host, { all: true, verbatim: true });
  return records.map(record => record.address);
}

/**
 * Validate a model-supplied URL. Throws `WebReadError` with a message a model can
 * act on rather than returning a boolean, because the refusal is what the agent
 * reads next.
 */
export async function guardUrl(raw: string, options: UrlGuardOptions = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new WebReadError('That is not a valid absolute URL.', 'invalid-url');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new WebReadError('Only http and https URLs can be read.', 'blocked-scheme');
  }
  if (url.username || url.password) {
    throw new WebReadError('URLs with embedded credentials are refused.', 'invalid-url');
  }
  if (!ALLOWED_PORTS.has(url.port)) {
    throw new WebReadError(`Port ${url.port} is not allowed. Use http or https on the default port.`, 'bad-port');
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) throw new WebReadError('That URL has no host.', 'invalid-url');
  if (BLOCKED_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new WebReadError('That host is not reachable from here.', 'blocked-host');
  }

  if (isIP(host)) {
    if (isPrivateAddress(host)) {
      throw new WebReadError('Private and link-local addresses are refused.', 'blocked-host');
    }
    return url;
  }

  const resolve = options.resolve ?? defaultResolve;
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new WebReadError(`Could not resolve ${host}.`, 'blocked-host');
  }
  if (addresses.length === 0) throw new WebReadError(`Could not resolve ${host}.`, 'blocked-host');
  if (addresses.some(address => isPrivateAddress(address))) {
    throw new WebReadError(`${host} resolves to a private address, which is refused.`, 'blocked-host');
  }

  return url;
}

/* ─── HTML to text ────────────────────────────────────────────────────────── */

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  bull: '•',
  copy: '©',
  deg: '°',
  times: '×',
};

export function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function collapse(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Readable text from an HTML document.
 *
 * A real reader (Readability) would be better and is a dependency we do not want
 * in a route handler. This is the 90% version: drop the elements that are never
 * prose, turn block boundaries into line breaks, keep list items and headings
 * legible, then decode entities. It keeps structure a model can use — a page of
 * bullets stays bullets.
 */
export function htmlToText(html: string): string {
  let text = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|canvas|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|main|aside|li|tr|h[1-6]|blockquote|pre|table|ul|ol)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<h[1-6]\b[^>]*>/gi, '\n\n')
    .replace(/<td\b[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ');

  text = decodeEntities(text);
  return collapse(text);
}

export function extractTitle(html: string): string | undefined {
  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  if (og?.[1]) return decodeEntities(og[1]).trim().slice(0, 200);
  const title = html.match(/<title[^>]*>([\s\S]{1,300}?)<\/title>/i);
  if (title?.[1]) return decodeEntities(title[1]).trim().replace(/\s+/g, ' ').slice(0, 200);
  return undefined;
}

/* ─── Reading a page ──────────────────────────────────────────────────────── */

export interface ReadPageOptions extends UrlGuardOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  /** Characters returned to the model. Beyond this, the caller gets a preview. */
  maxChars?: number;
}

const DEFAULT_TIMEOUT = 9_000;
const DEFAULT_MAX_BYTES = 400_000;
const DEFAULT_MAX_CHARS = 20_000;

const TEXTUAL = /^(text\/|application\/(json|xml|xhtml\+xml|rss\+xml|atom\+xml|ld\+json))/i;

export async function readPage(raw: string, options: ReadPageOptions = {}): Promise<PageRead> {
  /**
   * The guard throws; this function does not.
   *
   * `guardUrl` is a hard gate for a programmatic caller, but `readPage` feeds a
   * model, and a model reads a *refusal* — it changes plan. A throw here would
   * surface as a 500 and an unreadable run, which teaches nothing.
   */
  let url: URL;
  try {
    url = await guardUrl(raw, options);
  } catch (error) {
    const message = error instanceof WebReadError ? error.message : 'That URL could not be read.';
    return { ok: false, url: raw, text: '', error: message };
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url.toString(), {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        // A plain, honest user agent. Sites that refuse bots should refuse this.
        'User-Agent': 'SOHAM-Agent/1.0 (+page reader; contact: support@soham-ai.vercel.app)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5',
        'Accept-Language': 'en-IN,en;q=0.9,hi;q=0.8',
      },
    });

    if (!response.ok) {
      throw new WebReadError(`The page answered HTTP ${response.status}.`, 'http-error');
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType && !TEXTUAL.test(contentType)) {
      throw new WebReadError(`That URL is ${contentType.split(';')[0]}, not a readable document.`, 'not-text');
    }

    const raw_ = await response.text();
    const bytes = Math.min(raw_.length, maxBytes);
    const body = raw_.slice(0, bytes);
    const isHtml = /html/i.test(contentType) || /^\s*<(?:!doctype|html)/i.test(body);

    const text = isHtml ? htmlToText(body) : collapse(body);
    const truncated = raw_.length > bytes || text.length > maxChars;

    return {
      ok: true,
      url: raw,
      finalUrl: response.url && response.url !== raw ? response.url : undefined,
      title: isHtml ? extractTitle(body) : undefined,
      text: text.slice(0, maxChars),
      truncated,
    };
  } catch (error) {
    if (error instanceof WebReadError) return { ok: false, url: raw, text: '', error: error.message };
    if (error instanceof Error && error.name === 'AbortError') {
      return { ok: false, url: raw, text: '', error: `The page took longer than ${Math.round(timeoutMs / 1000)}s to answer.` };
    }
    return {
      ok: false,
      url: raw,
      text: '',
      error: error instanceof Error ? error.message.slice(0, 200) : 'The page could not be read.',
    };
  } finally {
    clearTimeout(timer);
  }
}

/* ─── Location ────────────────────────────────────────────────────────────── */

/** The visitor's address, as well as the proxy headers allow us to know it. */
export function clientIpFrom(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return (
    headers.get('cf-connecting-ip')?.trim() ||
    headers.get('x-real-ip')?.trim() ||
    forwarded ||
    ''
  );
}

export function isPublicClientIp(ip: string): boolean {
  if (!ip || !isIP(ip)) return false;
  return !isPrivateAddress(ip);
}

interface GeoCacheEntry {
  value: GeoLocation | null;
  expiresAt: number;
}

const GEO_TTL_MS = 20 * 60 * 1000;
const GEO_CACHE_MAX = 500;
const geoCache = new Map<string, GeoCacheEntry>();

/** Shape whatever a geo provider returned into our own type, or nothing. */
export function normaliseGeoPayload(body: unknown): GeoLocation | null {
  if (!body || typeof body !== 'object') return null;
  const raw = body as Record<string, unknown>;
  const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value.trim().slice(0, 80) : undefined;

  const location: GeoLocation = {
    city: text(raw.city),
    region: text(raw.region) ?? text(raw.region_name),
    country: text(raw.country) ?? text(raw.country_name),
    countryCode: (text(raw.country_code) ?? text(raw.countryCode))?.toUpperCase().slice(0, 2),
    timeZone: text(raw.timezone) ?? (raw.timezone && typeof raw.timezone === 'object' ? text((raw.timezone as Record<string, unknown>).id) : undefined),
    approximate: true,
    source: 'ip',
  };

  return location.city || location.region || location.country ? location : null;
}

async function fromIpWhoIs(ip: string, fetchImpl: typeof fetch, signal: AbortSignal) {
  const response = await fetchImpl(`https://ipwho.is/${encodeURIComponent(ip)}`, { signal });
  if (!response.ok) return null;
  const body = (await response.json()) as Record<string, unknown>;
  if (body.success === false) return null;
  return normaliseGeoPayload(body);
}

async function fromIpApiCo(ip: string, fetchImpl: typeof fetch, signal: AbortSignal) {
  const response = await fetchImpl(`https://ipapi.co/${encodeURIComponent(ip)}/json/`, { signal });
  if (!response.ok) return null;
  const body = (await response.json()) as Record<string, unknown>;
  if (body.error) return null;
  return normaliseGeoPayload(body);
}

/**
 * Resolve an IP to a city. Two keyless providers, first answer wins.
 *
 * Returns `null` rather than throwing: an unknown city costs a prompt one line,
 * while a rejected promise here would cost the run its context. Results are
 * cached per IP for 20 minutes — the same visitor asking twice should not spend
 * two lookups, and the cache is in-process, so nothing is written down anywhere.
 */
export async function geolocateIp(
  ip: string,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<GeoLocation | null> {
  if (!isPublicClientIp(ip)) return null;

  const cached = geoCache.get(ip);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 3_500);

  let location: GeoLocation | null = null;
  try {
    location = (await fromIpWhoIs(ip, fetchImpl, controller.signal)) ?? (await fromIpApiCo(ip, fetchImpl, controller.signal));
  } catch {
    location = null;
  } finally {
    clearTimeout(timer);
  }

  // Cap the cache so a busy day cannot grow it without bound.
  if (geoCache.size >= GEO_CACHE_MAX) {
    const oldest = geoCache.keys().next().value;
    if (oldest) geoCache.delete(oldest);
  }
  geoCache.set(ip, { value: location, expiresAt: Date.now() + GEO_TTL_MS });

  return location;
}

/** Test hook: the cache is process state, so tests need to clear it. */
export function __resetGeoCache(): void {
  geoCache.clear();
}
