import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  __resetGeoCache,
  clientIpFrom,
  decodeEntities,
  extractTitle,
  geolocateIp,
  guardUrl,
  htmlToText,
  isPrivateAddress,
  isPublicClientIp,
  normaliseGeoPayload,
  readPage,
  WebReadError,
} from './agent-web';

describe('isPrivateAddress', () => {
  it('refuses loopback, private, link-local and carrier-grade NAT', () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '172.16.5.4', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0']) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
  });

  it('refuses the IPv6 equivalents', () => {
    for (const address of ['::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
  });

  it('allows public addresses', () => {
    for (const address of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700::1111']) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });

  it('refuses anything that is not an IP at all', () => {
    expect(isPrivateAddress('example.com')).toBe(true);
    expect(isPrivateAddress('')).toBe(true);
  });
});

describe('guardUrl', () => {
  const publicResolve = async () => ['93.184.216.34'];

  it('accepts a public https URL', async () => {
    const url = await guardUrl('https://example.com/article', { resolve: publicResolve });
    expect(url.hostname).toBe('example.com');
  });

  it('refuses other schemes', async () => {
    await expect(guardUrl('ftp://example.com')).rejects.toBeInstanceOf(WebReadError);
    await expect(guardUrl('file:///etc/passwd')).rejects.toThrow(/http and https/i);
    await expect(guardUrl('javascript:alert(1)')).rejects.toThrow(/http and https/i);
  });

  it('refuses credentials in the URL', async () => {
    await expect(guardUrl('https://user:pass@example.com', { resolve: publicResolve })).rejects.toThrow(/credentials/i);
  });

  it('refuses unusual ports', async () => {
    await expect(guardUrl('https://example.com:8080/x', { resolve: publicResolve })).rejects.toThrow(/Port 8080/);
  });

  it('refuses localhost, cloud metadata and internal names without a DNS lookup', async () => {
    const resolve = vi.fn(publicResolve);
    await expect(guardUrl('http://localhost:80/admin', { resolve })).rejects.toThrow(/not reachable/);
    await expect(guardUrl('http://169.254.169.254/latest/meta-data', { resolve })).rejects.toThrow(/Private and link-local/);
    await expect(guardUrl('https://metadata.google.internal/computeMetadata', { resolve })).rejects.toThrow(/not reachable/);
    await expect(guardUrl('http://printer.local', { resolve })).rejects.toThrow(/not reachable/);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('refuses a hostname that resolves to a private address', async () => {
    await expect(guardUrl('https://internal.example.com', { resolve: async () => ['10.0.0.5'] })).rejects.toThrow(
      /resolves to a private address/,
    );
  });

  it('refuses a hostname that does not resolve', async () => {
    await expect(
      guardUrl('https://nope.test', {
        resolve: async () => {
          throw new Error('ENOTFOUND');
        },
      }),
    ).rejects.toThrow(/Could not resolve/);
  });

  it('rejects nonsense', async () => {
    await expect(guardUrl('not a url')).rejects.toThrow(/not a valid/);
  });
});

describe('htmlToText', () => {
  it('drops scripts, styles and comments', () => {
    const text = htmlToText(
      '<html><head><style>.a{color:red}</style><script>alert(1)</script></head><body><p>Hello</p><!-- hidden --></body></html>',
    );
    expect(text).toBe('Hello');
  });

  it('keeps list structure legible', () => {
    const text = htmlToText('<ul><li>First</li><li>Second</li></ul>');
    expect(text).toContain('• First');
    expect(text).toContain('• Second');
  });

  it('separates headings and paragraphs', () => {
    const text = htmlToText('<h2>Title</h2><p>One</p><p>Two</p>');
    expect(text.split('\n').filter(Boolean)).toEqual(['Title', 'One', 'Two']);
  });

  it('decodes entities, including numeric ones', () => {
    expect(htmlToText('<p>Tom &amp; Jerry&nbsp;say &#8220;hi&#8221;</p>')).toBe('Tom & Jerry say “hi”');
    expect(decodeEntities('&lt;tag&gt; &hellip;')).toBe('<tag> …');
  });

  it('leaves an unknown entity alone rather than mangling it', () => {
    expect(decodeEntities('&notarealentity;')).toBe('&notarealentity;');
  });
});

describe('extractTitle', () => {
  it('prefers og:title', () => {
    expect(extractTitle('<meta property="og:title" content="OG title"><title>HTML title</title>')).toBe('OG title');
  });

  it('falls back to the title element and tidies whitespace', () => {
    expect(extractTitle('<title>  A   long\ntitle </title>')).toBe('A long title');
  });

  it('returns undefined when there is none', () => {
    expect(extractTitle('<p>no title</p>')).toBeUndefined();
  });
});

describe('readPage', () => {
  const html = '<html><head><title>Doc</title></head><body><p>Body text</p></body></html>';

  const fakeFetch = (body: string, init: { status?: number; type?: string } = {}) =>
    vi.fn(async () => new Response(body, { status: init.status ?? 200, headers: { 'content-type': init.type ?? 'text/html' } }));

  it('returns readable text, a title and the final URL', async () => {
    const page = await readPage('https://93.184.216.34/page', { fetchImpl: fakeFetch(html) as unknown as typeof fetch });
    expect(page.ok).toBe(true);
    expect(page.title).toBe('Doc');
    expect(page.text).toContain('Body text');
  });

  it('reads plain text without pretending it is HTML', async () => {
    const page = await readPage('https://93.184.216.34/notes.txt', {
      fetchImpl: fakeFetch('just some text', { type: 'text/plain' }) as unknown as typeof fetch,
    });
    expect(page.ok).toBe(true);
    expect(page.text).toBe('just some text');
    expect(page.title).toBeUndefined();
  });

  it('refuses a binary document', async () => {
    const page = await readPage('https://93.184.216.34/scan.pdf', {
      fetchImpl: fakeFetch('%PDF-1.4', { type: 'application/pdf' }) as unknown as typeof fetch,
    });
    expect(page.ok).toBe(false);
    expect(page.error).toContain('not a readable document');
  });

  it('reports an HTTP error', async () => {
    const page = await readPage('https://93.184.216.34/missing', {
      fetchImpl: fakeFetch('nope', { status: 404 }) as unknown as typeof fetch,
    });
    expect(page.ok).toBe(false);
    expect(page.error).toContain('404');
  });

  it('caps how much text it returns', async () => {
    const page = await readPage('https://93.184.216.34/long', {
      fetchImpl: fakeFetch(`<p>${'x'.repeat(5_000)}</p>`) as unknown as typeof fetch,
      maxChars: 500,
    });
    expect(page.ok).toBe(true);
    expect(page.text.length).toBeLessThanOrEqual(500);
    expect(page.truncated).toBe(true);
  });

  it('never throws: a blocked URL comes back as a refusal', async () => {
    const page = await readPage('http://127.0.0.1:80/admin', { fetchImpl: fakeFetch(html) as unknown as typeof fetch });
    expect(page.ok).toBe(false);
    expect(page.error).toContain('Private and link-local');
  });

  it('reports a timeout as a timeout', async () => {
    const hanging = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    ) as unknown as typeof fetch;

    const page = await readPage('https://93.184.216.34/slow', { fetchImpl: hanging, timeoutMs: 20 });
    expect(page.ok).toBe(false);
    expect(page.error).toContain('took longer');
  });
});

describe('client address', () => {
  it('takes the first forwarded address', () => {
    const headers = new Headers({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1' });
    expect(clientIpFrom(headers)).toBe('203.0.113.9');
  });

  it('prefers the CDN header when present', () => {
    const headers = new Headers({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '203.0.113.9' });
    expect(clientIpFrom(headers)).toBe('203.0.113.7');
  });

  it('is empty when nothing is set', () => {
    expect(clientIpFrom(new Headers())).toBe('');
    expect(isPublicClientIp('')).toBe(false);
    expect(isPublicClientIp('127.0.0.1')).toBe(false);
    expect(isPublicClientIp('203.0.113.9')).toBe(true);
  });
});

describe('geolocation', () => {
  afterEach(() => {
    __resetGeoCache();
    vi.unstubAllGlobals();
  });

  it('normalises the ipwho.is shape, including the nested timezone', () => {
    expect(
      normaliseGeoPayload({
        success: true,
        city: 'Mawana',
        region: 'Uttar Pradesh',
        country: 'India',
        country_code: 'IN',
        timezone: { id: 'Asia/Kolkata' },
      }),
    ).toMatchObject({ city: 'Mawana', countryCode: 'IN', timeZone: 'Asia/Kolkata', approximate: true });
  });

  it('normalises the ipapi.co shape', () => {
    expect(normaliseGeoPayload({ city: 'Mawana', country_name: 'India', country_code: 'IN', timezone: 'Asia/Kolkata' })).toMatchObject({
      country: 'India',
      timeZone: 'Asia/Kolkata',
    });
  });

  it('returns null for junk or a failure', () => {
    expect(normaliseGeoPayload(null)).toBeNull();
    expect(normaliseGeoPayload({ error: true })).toBeNull();
    expect(normaliseGeoPayload({ city: '' })).toBeNull();
  });

  it('does not look up a private address', async () => {
    const fetchSpy = vi.fn();
    await expect(geolocateIp('10.0.0.5', { fetchImpl: fetchSpy as unknown as typeof fetch })).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('falls back to the second provider', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('ipwho.is')) return new Response('{}', { status: 200 });
      return new Response(JSON.stringify({ city: 'Mawana', country_name: 'India' }), { status: 200 });
    }) as unknown as typeof fetch;

    await expect(geolocateIp('203.0.113.9', { fetchImpl })).resolves.toMatchObject({ city: 'Mawana' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('caches per address so a second look costs nothing', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ success: true, city: 'Mawana', country: 'India' }), { status: 200 }),
    ) as unknown as typeof fetch;

    await geolocateIp('203.0.113.9', { fetchImpl });
    await geolocateIp('203.0.113.9', { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('returns null when both providers fail', async () => {
    const fetchImpl = vi.fn(async () => new Response('boom', { status: 500 })) as unknown as typeof fetch;
    await expect(geolocateIp('203.0.113.9', { fetchImpl })).resolves.toBeNull();
  });
});
