/**
 * Outbound URL policy — offline tests.
 *
 * The rule being tested: before this server asks Jina or Firecrawl to fetch a
 * page, the target has to be a public unicast host over http(s) on a normal
 * port. Everything else is refused here, where the refusal can be explained,
 * instead of becoming a request from a third party's network with our key on it.
 *
 * No network: DNS is injected, and the four "resolves to private" cases use the
 * resolver directly. The capped-reader case uses a synthetic stream so a
 * gigabyte page costs nothing to test.
 */

import assert from 'node:assert/strict';

import {
  checkOutboundUrl,
  isPrivateAddress,
  readTextCapped,
} from '../tools/url-safety';
import { readWebPage } from '../tools/page-reader';

let failures = 0;

async function check(name: string, run: () => Promise<void> | void) {
  try {
    await run();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${error instanceof Error ? error.message : String(error)}`);
  }
}

const publicResolver = async () => ['93.184.216.34'];
const privateResolver = async () => ['93.184.216.34', '10.1.2.3'];

async function expectRefused(raw: string, code: string, options = { resolve: publicResolver }) {
  const verdict = await checkOutboundUrl(raw, options);
  assert.equal(verdict.ok, false, `${raw} should have been refused`);
  if (verdict.ok) return;
  assert.equal(verdict.code, code, `${raw}: expected ${code}, got ${verdict.code}`);
  assert.ok(verdict.message.length > 10, 'refusal must carry a sentence a caller can show');
}

async function main() {
  console.log('\nAddress classification');

  await check('link-local metadata range is private', () => {
    assert.equal(isPrivateAddress('169.254.169.254'), true);
  });
  await check('loopback, RFC1918, CGNAT and ULA are private', () => {
    for (const address of ['127.0.0.1', '10.0.0.1', '172.16.5.4', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1']) {
      assert.equal(isPrivateAddress(address), true, `${address} should be private`);
    }
  });
  await check('a public address is not private', () => {
    assert.equal(isPrivateAddress('93.184.216.34'), false);
    assert.equal(isPrivateAddress('1.1.1.1'), false);
    assert.equal(isPrivateAddress('2606:2800:220:1:248:1893:25c8:1946'), false);
  });
  await check('IPv4-mapped loopback is judged on the mapped address', () => {
    assert.equal(isPrivateAddress('::ffff:127.0.0.1'), true);
    assert.equal(isPrivateAddress('::ffff:93.184.216.34'), false);
  });

  console.log('\nScheme, credentials, port');

  await check('file:// is refused', () => expectRefused('file:///etc/passwd', 'BLOCKED_SCHEME'));
  await check('javascript: is refused', () => expectRefused('javascript:alert(1)', 'BLOCKED_SCHEME'));
  await check('gopher:// is refused', () => expectRefused('gopher://example.com/', 'BLOCKED_SCHEME'));
  await check('credentials in the URL are refused', () => expectRefused('https://user:pass@example.com/', 'CREDENTIALS_IN_URL'));
  await check('port 8080 is refused', () => expectRefused('http://example.com:8080/admin', 'BAD_PORT'));
  await check('garbage is refused', () => expectRefused('not a url', 'INVALID_URL'));

  console.log('\nHosts that must never be fetched');

  /*
   * These are the ones that make an SSRF expensive: cloud metadata answers with
   * credentials, and `localhost` on the backend port is the API itself.
   */
  for (const host of ['169.254.169.254', '127.0.0.1', '10.1.2.3', '192.168.0.10', '0.0.0.0', '[::1]']) {
    await check(`${host} is refused`, () => expectRefused(`http://${host}/`, 'BLOCKED_HOST'));
  }
  for (const host of ['localhost', 'metadata.google.internal', 'anything.internal', 'printer.local']) {
    await check(`${host} is refused by name`, () => expectRefused(`http://${host}/`, 'BLOCKED_HOST'));
  }
  await check('a hostname that resolves to a private address is refused', () =>
    expectRefused('https://sneaky.example.com/', 'BLOCKED_HOST', { resolve: privateResolver }),
  );
  await check('a hostname that does not resolve is refused', () =>
    expectRefused('https://nope.invalid/', 'RESOLUTION_FAILED', {
      resolve: async () => {
        throw new Error('ENOTFOUND');
      },
    }),
  );

  console.log('\nPublic pages still work');

  await check('https example.com passes', async () => {
    const verdict = await checkOutboundUrl('https://example.com/article', { resolve: publicResolver });
    assert.equal(verdict.ok, true);
  });
  await check('a public IP literal passes without DNS', async () => {
    const verdict = await checkOutboundUrl('https://1.1.1.1/', { resolve: async () => { throw new Error('should not resolve'); } });
    assert.equal(verdict.ok, true);
  });
  await check('allowPrivate opts a self-hosted install in', async () => {
    const verdict = await checkOutboundUrl('http://192.168.1.5/wiki', { allowPrivate: true });
    assert.equal(verdict.ok, true);
  });

  console.log('\nThe reader refuses before it spends a request');

  await check('readWebPage reports a refusal instead of "unreachable"', async () => {
    const page = await readWebPage('http://169.254.169.254/latest/meta-data/');
    assert.equal(page.text, '');
    assert.ok(page.refusal, 'a refusal must be reported, not swallowed into an empty page');
    assert.equal(page.refusal?.code, 'BLOCKED_HOST');
    assert.match(page.refusal?.message ?? '', /private|link-local/i);
  });

  console.log('\nBodies are capped');

  await check('readTextCapped stops at the limit and does not buffer the rest', async () => {
    const chunk = new Uint8Array(1024).fill(65); // 'A'
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        if (pulls > 5000) {
          controller.close();
          return;
        }
        controller.enqueue(chunk);
      },
    });
    const text = await readTextCapped(new Response(stream), 4096);
    assert.ok(text.length <= 4096 + 8, `expected ~4KB, got ${text.length}`);
    assert.ok(pulls < 5000, 'the reader must stop pulling once the cap is reached');
  });

  console.log(failures === 0 ? '\nURL safety: all checks passed' : `\nURL safety: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

void main().catch(error => {
  console.error(error);
  process.exit(1);
});
