/**
 * n8n, served under `/workflow` of this backend.
 * ─────────────────────────────────────────────────────────────────────────────
 * Render routes by hostname. There is no way to say "serve that container under a
 * path of this one", and the n8n editor keeps a WebSocket open, which rules out the
 * usual rewrite tricks. So if n8n has to live at `https://<this-host>/workflow`,
 * something in front of it has to forward the prefix **unchanged** — and this
 * process is the only thing already listening on a public host that belongs to us.
 *
 * What that costs, stated plainly because it is a real cost: this backend becomes
 * n8n's front door. If it is asleep, n8n is unreachable; if it is redeploying, the
 * editor drops. That is the price of the path.
 *
 * Two rules make it work, and both are easy to get wrong:
 *
 *   1. **Never strip the prefix.** n8n is configured with `N8N_PATH=/workflow/` and
 *      matches that prefix itself. A proxy that rewrites `/workflow/rest/login` to
 *      `/rest/login` produces a page that loads and then 404s on every request it
 *      makes.
 *   2. **Mount before everything else.** Before `compression` (which would gzip an
 *      already-gzipped response), before the JSON body parser (which would consume
 *      a stream n8n never gets), before the security headers (whose CSP would block
 *      the editor's inline scripts), and before auth (n8n has its own login).
 *
 * Written against Node's own `http`/`https` rather than a proxy dependency: this is
 * the one path in the process that must not buffer, must not transform, and must
 * carry an upgrade, and that is about eighty lines of clearly auditable code.
 */

import * as http from 'http';
import * as https from 'https';
import type { IncomingMessage, ServerResponse } from 'http';
import type { Socket } from 'net';
import type { NextFunction, Request, Response } from 'express';

import { logger } from '../utils/logger';

/** Where n8n lives. A path here is ignored: the incoming path is what gets sent. */
const UPSTREAM_VAR = 'N8N_UPSTREAM_URL';
const PREFIX = '/workflow';

/** Headers that describe one hop and must not be forwarded to the next. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function upstream(): URL | null {
  const raw = (process.env[UPSTREAM_VAR] ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    // Drop any path: the request keeps its own, prefix included.
    url.pathname = '/';
    url.search = '';
    return url;
  } catch {
    return null;
  }
}

/** True for `/workflow`, `/workflow/` and anything below it — and nothing else. */
export function isWorkflowPath(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  const path = rawUrl.split('?')[0].split('#')[0];
  return path === PREFIX || path === `${PREFIX}/` || path.startsWith(`${PREFIX}/`);
}

function forwardedHeaders(req: IncomingMessage): http.OutgoingHttpHeaders {
  const headers: http.OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (HOP_BY_HOP.has(name.toLowerCase())) continue;
    if (name.toLowerCase() === 'host') continue;
    headers[name] = value;
  }

  // n8n reads the client address for its login rate limiter, and the browser's
  // address is the only one that means anything.
  const prior = req.headers['x-forwarded-for'];
  const client = req.socket?.remoteAddress ?? '';
  headers['x-forwarded-for'] = prior ? `${prior}, ${client}` : client;
  headers['x-forwarded-proto'] = 'https';
  headers['x-forwarded-host'] = String(req.headers.host ?? '');
  return headers;
}

function unavailable(res: Response, detail: string): void {
  res.status(503).json({
    error: 'N8N_PROXY_NOT_CONFIGURED',
    code: 'N8N_PROXY_NOT_CONFIGURED',
    message: `${detail} Set ${UPSTREAM_VAR} to n8n's own origin (for example https://soham-n8n.onrender.com) to serve it at /workflow.`,
  });
}

function badGateway(res: Response, detail: string): void {
  res.status(502).json({
    error: 'N8N_UPSTREAM_UNREACHABLE',
    code: 'N8N_UPSTREAM_UNREACHABLE',
    message: `${UPSTREAM_VAR} is set, but that host did not answer: ${detail}`,
  });
}

/**
 * Express middleware. Mount it with `app.use(n8nWorkflowProxy())` **first thing**
 * after the app is created; it calls `next()` for every path outside `/workflow`.
 */
export function n8nWorkflowProxy() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const url = req.originalUrl ?? req.url;
    if (!isWorkflowPath(url)) {
      next();
      return;
    }

    const target = upstream();
    if (!target) {
      unavailable(res, `${UPSTREAM_VAR} is not set, so there is nothing at /workflow to serve.`);
      return;
    }

    // `https://host/workflow` without the slash is a 404 inside n8n, which matches
    // its base path byte for byte. Send the browser to the form that works.
    const pathOnly = url.split('?')[0];
    if (pathOnly === PREFIX) {
      const query = url.includes('?') ? url.slice(url.indexOf('?')) : '';
      res.redirect(308, `${PREFIX}/${query}`);
      return;
    }

    const transport = target.protocol === 'https:' ? https : http;
    const proxyReq = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        method: req.method,
        // The prefix travels unchanged — this is the whole contract.
        path: url,
        headers: forwardedHeaders(req),
      },
      (proxyRes: IncomingMessage) => {
        res.status(proxyRes.statusCode ?? 502);
        for (const [name, value] of Object.entries(proxyRes.headers)) {
          if (value === undefined) continue;
          if (HOP_BY_HOP.has(name.toLowerCase())) continue;
          try {
            res.setHeader(name, value);
          } catch {
            // A malformed upstream header must not take the response down with it.
          }
        }
        proxyRes.pipe(res);
        proxyRes.on('error', () => res.destroy());
      },
    );

    // The n8n editor holds long-lived connections open (SSE for run progress);
    // a short idle timeout would cut them. Two minutes only catches a dead socket.
    proxyReq.setTimeout(120_000, () => {
      proxyReq.destroy(new Error('upstream timeout after 120s'));
    });

    proxyReq.on('error', error => {
      logger.warn('n8n proxy request failed', {
        path: url,
        requestId: req.requestId,
        error: error.message,
      });
      if (!res.headersSent) badGateway(res, error.message);
      else res.destroy();
    });

    // Client hung up first (a closed tab, a cancelled upload): stop the upstream
    // work instead of letting it finish into a broken pipe.
    res.on('close', () => {
      if (!res.writableEnded) proxyReq.destroy();
    });

    req.pipe(proxyReq);
  };
}

/** Write one raw HTTP response head onto a socket, for the upgrade path. */
function writeHead(
  socket: Socket,
  statusCode: number,
  statusMessage: string,
  headers: http.IncomingHttpHeaders,
): void {
  const lines = [`HTTP/1.1 ${statusCode} ${statusMessage}`];
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) lines.push(`${name}: ${item}`);
    else lines.push(`${name}: ${value}`);
  }
  socket.write(`${lines.join('\r\n')}\r\n\r\n`);
}

/**
 * WebSocket forwarding. Without this the editor loads and then sits on
 * "connecting…" forever, because everything live in n8n — run progress, the push
 * channel that updates the canvas — arrives over a socket, not over HTTP.
 *
 * Attach with `attachWorkflowProxy(server, app)` once the HTTP server exists.
 * Returns the listener so a caller can remove it.
 */
export function handleWorkflowUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): boolean {
  if (!isWorkflowPath(req.url)) return false;

  const target = upstream();
  if (!target) {
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return true;
  }

  const transport = target.protocol === 'https:' ? https : http;
  /*
   * `upgrade` and `connection` have to survive this hop even though they are
   * hop-by-hop: they are what makes it an upgrade. Everything else in the list
   * still goes.
   */
  const headers = forwardedHeaders(req);
  if (req.headers.upgrade) headers.upgrade = req.headers.upgrade;
  if (req.headers.connection) headers.connection = req.headers.connection;

  const proxyReq = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === 'https:' ? 443 : 80),
    method: req.method,
    path: req.url,
    headers,
  });

  proxyReq.on('upgrade', (proxyRes: IncomingMessage, proxySocket: Socket, proxyHead: Buffer) => {
    // Relay the acceptance verbatim: the browser validates Sec-WebSocket-Accept,
    // so a re-serialised head is a failed handshake.
    writeHead(socket, proxyRes.statusCode ?? 101, proxyRes.statusMessage ?? 'Switching Protocols', proxyRes.headers);
    if (proxyHead?.length) socket.write(proxyHead);
    if (head?.length) proxySocket.write(head);

    proxySocket.setTimeout(0);
    socket.setTimeout(0);
    proxySocket.on('error', () => socket.destroy());
    socket.on('error', () => proxySocket.destroy());
    proxySocket.on('close', () => socket.destroy());
    socket.on('close', () => proxySocket.destroy());
    proxySocket.pipe(socket);
    socket.pipe(proxySocket);
  });

  proxyReq.on('response', proxyRes => {
    // The upstream declined to upgrade. Pass its refusal through so the client
    // reports a real status instead of hanging.
    writeHead(socket, proxyRes.statusCode ?? 502, proxyRes.statusMessage ?? 'Bad Gateway', proxyRes.headers);
    proxyRes.pipe(socket);
  });

  proxyReq.on('error', error => {
    logger.warn('n8n proxy upgrade failed', { path: req.url, error: error.message });
    socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });

  socket.on('error', () => proxyReq.destroy());
  proxyReq.end();
  return true;
}

/** True when this deployment claims to serve n8n at /workflow. */
export function workflowProxyEnabled(): boolean {
  return upstream() !== null;
}

export const WORKFLOW_PREFIX = PREFIX;
export const WORKFLOW_UPSTREAM_VAR = UPSTREAM_VAR;
