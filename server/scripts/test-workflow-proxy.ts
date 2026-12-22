/**
 * n8n under `/workflow` — offline tests.
 *
 * A reverse proxy is only correct in the ways nobody checks by hand: whether the
 * prefix arrived intact, whether the body was streamed rather than eaten, whether
 * the status and the cookie came back, and — the one that fails silently in a
 * browser — whether the upgrade survived.
 *
 * So this starts a real upstream, a real express app and a real socket, and looks at
 * what the upstream actually received. No mocks: a mocked `http.request` cannot
 * tell you that a stream was consumed before it was forwarded.
 */

import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';

import '../middleware/request-id';
import { n8nWorkflowProxy, isWorkflowPath } from '../proxy/n8n';
import { attachWorkflowProxy } from '../proxy/mount';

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

/**
 * Close a server without waiting for sockets a test deliberately upgraded.
 *
 * `server.close()` only resolves once every connection is gone, and an upgraded
 * socket outlives the request that opened it — so a passing run would hang forever
 * at the end of the file. Track connections and destroy them on the way out.
 */
function closeServer(server: http.Server, sockets: Set<import('net').Socket>): Promise<void> {
  return new Promise<void>(resolve => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

interface Seen {
  method: string;
  url: string;
  body: string;
  headers: http.IncomingHttpHeaders;
}

/** An upstream that records what reached it and answers in a recognisable way. */
async function startUpstream(): Promise<{ url: string; seen: Seen[]; upgraded: string[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const upgraded: string[] = [];
  const sockets = new Set<import('net').Socket>();

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk as Buffer));
    req.on('end', () => {
      seen.push({
        method: req.method ?? '',
        url: req.url ?? '',
        body: Buffer.concat(chunks).toString('utf8'),
        headers: req.headers,
      });

      if ((req.url ?? '').includes('/teapot')) {
        res.writeHead(418, { 'x-upstream-marker': 'teapot', 'set-cookie': 'n8n-auth=abc; Path=/workflow/; HttpOnly' });
        res.end('short and stout');
        return;
      }

      res.writeHead(200, { 'content-type': 'application/json', 'x-upstream-marker': 'ok' });
      res.end(JSON.stringify({ path: req.url, method: req.method, body: Buffer.concat(chunks).toString('utf8') }));
    });
  });

  server.on('upgrade', (req, socket) => {
    upgraded.push(req.url ?? '');
    const key = String(req.headers['sec-websocket-key'] ?? '');
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    // A minimal echo, enough to prove bytes travel both ways through the proxy.
    socket.on('data', data => socket.write(data));
    socket.on('error', () => socket.destroy());
  });

  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    upgraded,
    close: () => closeServer(server, sockets),
  };
}

/** The backend's app, with only what the proxy needs around it. */
async function startProxyApp(): Promise<{ origin: string; close: () => Promise<void> }> {
  const app = express();
  app.use(n8nWorkflowProxy());
  app.get('/api/other', (_req, res) => res.json({ reached: 'the api' }));

  const server = http.createServer(app);
  const detach = attachWorkflowProxy(server);
  const sockets = new Set<import('net').Socket>();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    origin: `http://127.0.0.1:${port}`,
    close: async () => {
      detach();
      await closeServer(server, sockets);
    },
  };
}

interface Result {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function request(
  origin: string,
  path: string,
  options: { method?: string; body?: string; headers?: Record<string, string> } = {},
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${origin}${path}`,
      { method: options.method ?? 'GET', headers: options.headers },
      res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk as Buffer));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

/** Open a WebSocket-shaped upgrade and return the observed handshake plus a socket. */
function upgrade(origin: string, path: string): Promise<{ status: number; accept?: string; socket?: import('net').Socket }> {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request(`${origin}${path}`, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
      },
    });

    req.on('upgrade', (res, socket) => {
      resolve({ status: res.statusCode ?? 0, accept: String(res.headers['sec-websocket-accept'] ?? ''), socket });
    });
    req.on('response', res => resolve({ status: res.statusCode ?? 0 }));
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  console.log('n8n at /workflow — offline tests\n');

  const upstreamCtl = await startUpstream();
  const appCtl = await startProxyApp();

  try {
    /* ── Path matching ─────────────────────────────────────────────────── */

    console.log('What counts as /workflow');

    await check('/workflow, /workflow/ and below are the proxy — nothing else is', () => {
      assert.equal(isWorkflowPath('/workflow'), true);
      assert.equal(isWorkflowPath('/workflow/'), true);
      assert.equal(isWorkflowPath('/workflow/rest/login'), true);
      assert.equal(isWorkflowPath('/workflow/rest/login?x=1'), true);
      assert.equal(isWorkflowPath('/workflows'), false, 'a path that merely starts with the same letters is not it');
      assert.equal(isWorkflowPath('/api/workflow'), false);
      assert.equal(isWorkflowPath('/workflow-admin'), false);
    });

    /* ── Unconfigured ──────────────────────────────────────────────────── */

    console.log('\nWhen it is not configured');

    await check('without N8N_UPSTREAM_URL the path answers 503 and names the variable', async () => {
      delete process.env.N8N_UPSTREAM_URL;
      const res = await request(appCtl.origin, '/workflow/rest/login');
      assert.equal(res.status, 503);
      assert.match(res.body, /N8N_PROXY_NOT_CONFIGURED/);
      assert.match(res.body, /N8N_UPSTREAM_URL/);
    });

    await check('every other route still works untouched', async () => {
      delete process.env.N8N_UPSTREAM_URL;
      const res = await request(appCtl.origin, '/api/other');
      assert.equal(res.status, 200);
      assert.match(res.body, /the api/);
      assert.equal(upstreamCtl.seen.length, 0, 'a non-proxied path must not reach n8n');
    });

    /* ── The contract: the prefix survives ─────────────────────────────── */

    console.log('\nThe prefix, unchanged');

    process.env.N8N_UPSTREAM_URL = upstreamCtl.url;

    await check('/workflow/rest/login reaches the upstream as /workflow/rest/login', async () => {
      upstreamCtl.seen.length = 0;
      const res = await request(appCtl.origin, '/workflow/rest/login');
      assert.equal(res.status, 200);
      assert.equal(upstreamCtl.seen.length, 1);
      assert.equal(
        upstreamCtl.seen[0].url,
        '/workflow/rest/login',
        'n8n is configured with N8N_PATH=/workflow/ and matches the prefix itself: stripping it here breaks every request the editor makes',
      );
    });

    await check('the query string survives too', async () => {
      upstreamCtl.seen.length = 0;
      await request(appCtl.origin, '/workflow/rest/runs?limit=5&cursor=a%2Fb');
      assert.equal(upstreamCtl.seen[0].url, '/workflow/rest/runs?limit=5&cursor=a%2Fb');
    });

    await check('/workflow is redirected to /workflow/ rather than 404ing inside n8n', async () => {
      upstreamCtl.seen.length = 0;
      const res = await request(appCtl.origin, '/workflow?x=1');
      assert.equal(res.status, 308);
      assert.equal(res.headers.location, '/workflow/?x=1');
      assert.equal(upstreamCtl.seen.length, 0, 'the redirect happens here, so n8n never sees the broken form');
    });

    /* ── Streaming, both directions ────────────────────────────────────── */

    console.log('\nBodies and answers');

    await check('a POST body is forwarded intact (nothing consumed it first)', async () => {
      upstreamCtl.seen.length = 0;
      const body = JSON.stringify({ name: 'nightly', nodes: [1, 2, 3], nested: { ok: true } });
      const res = await request(appCtl.origin, '/workflow/rest/workflows', {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json' },
      });
      assert.equal(res.status, 200);
      assert.equal(upstreamCtl.seen[0].body, body);
      assert.equal(JSON.parse(res.body).body, body);
    });

    await check('the upstream status and its headers come back, cookie included', async () => {
      const res = await request(appCtl.origin, '/workflow/rest/teapot');
      assert.equal(res.status, 418);
      assert.equal(res.headers['x-upstream-marker'], 'teapot');
      assert.match(String(res.headers['set-cookie']), /n8n-auth=abc/);
      assert.equal(res.body, 'short and stout');
    });

    await check('the caller\'s address is forwarded, or n8n\'s login limiter counts everyone as one', async () => {
      upstreamCtl.seen.length = 0;
      await request(appCtl.origin, '/workflow/rest/login');
      assert.ok(upstreamCtl.seen[0].headers['x-forwarded-for'], 'X-Forwarded-For is required');
      assert.equal(upstreamCtl.seen[0].headers['x-forwarded-proto'], 'https');
    });

    await check('a dead upstream is a named 502, not a hang', async () => {
      process.env.N8N_UPSTREAM_URL = 'http://127.0.0.1:1';
      const res = await request(appCtl.origin, '/workflow/rest/login');
      assert.equal(res.status, 502);
      assert.match(res.body, /N8N_UPSTREAM_UNREACHABLE/);
      process.env.N8N_UPSTREAM_URL = upstreamCtl.url;
    });

    /* ── The upgrade ───────────────────────────────────────────────────── */

    console.log('\nThe socket the editor lives on');

    await check('/workflow/push upgrades through to the upstream', async () => {
      upstreamCtl.upgraded.length = 0;
      const result = await upgrade(appCtl.origin, '/workflow/push');

      assert.equal(result.status, 101, 'without this the editor loads and then never updates');
      assert.equal(result.accept?.length, 28, 'Sec-WebSocket-Accept is relayed verbatim; the browser validates it');
      assert.deepEqual(upstreamCtl.upgraded, ['/workflow/push'], 'the upgrade carries the prefix like any other request');

      result.socket?.destroy();
    });

    await check('bytes travel both ways once upgraded', async () => {
      const result = await upgrade(appCtl.origin, '/workflow/push');
      assert.ok(result.socket, 'expected a socket');

      const echo = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no echo within 2s')), 2_000);
        result.socket!.once('data', (data: Buffer) => {
          clearTimeout(timer);
          resolve(data.toString('utf8'));
        });
        result.socket!.write('ping-through-the-proxy');
      });

      assert.equal(echo, 'ping-through-the-proxy');
      result.socket!.destroy();
    });

    await check('an upgrade outside /workflow is not forwarded', async () => {
      upstreamCtl.upgraded.length = 0;
      // Either the socket is closed outright or the request falls through to the
      // express app. What must not happen is n8n receiving it.
      let socket: import('net').Socket | undefined;
      try {
        socket = (await upgrade(appCtl.origin, '/socket/other')).socket;
      } catch {
        socket = undefined; // closed before a handshake: the expected outcome
      }
      assert.deepEqual(upstreamCtl.upgraded, []);
      socket?.destroy();
    });
  } finally {
    await appCtl.close();
    await upstreamCtl.close();
    delete process.env.N8N_UPSTREAM_URL;
  }

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch(error => {
  console.error('Test run crashed:', error);
  process.exitCode = 1;
});
