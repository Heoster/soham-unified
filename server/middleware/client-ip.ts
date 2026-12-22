/**
 * Whose rate-limit bucket is this request in?
 *
 * ── The bug this fixes ──────────────────────────────────────────────────────
 *
 * The backend used `req.ip` with `trust proxy = 1`. Behind the Next proxy, that
 * is not the visitor: the browser talks to Vercel, Vercel's route handler adds
 * the service key, and *that server* opens a fresh connection to this process.
 * The proxy never set `X-Forwarded-For`, so `req.ip` was the proxy's address —
 * the same value for every user on the planet.
 *
 * Two consequences, both bad in opposite directions:
 *
 *   • `20/min for /chat` was a *global* ceiling. Once aggregate traffic passed
 *     it, everyone started getting 429 at the same moment, and no individual
 *     client was doing anything wrong.
 *   • Per-visitor accounting was fiction: one heavy user consumed the budget of
 *     everyone else.
 *
 * Raising `trust proxy` does not fix it. A public backend that trusts
 * `X-Forwarded-For` lets any caller choose their own bucket, and anyone holding
 * the service key can reach this process directly.
 *
 * ── What we do instead ──────────────────────────────────────────────────────
 *
 * The proxy states which client it believes it is acting for, and signs that
 * statement with the shared service key:
 *
 *     X-Client-IP:      203.0.113.7
 *     X-Client-IP-Sig:  HMAC-SHA256(secret, "203.0.113.7")
 *
 * The signature is the whole point: a caller without the key cannot mint one, so
 * forging the header gains nothing. A request with no header, or a bad one, is
 * keyed by its socket address exactly as before — never by the unverified value.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';

export const CLIENT_IP_HEADER = 'x-client-ip';
export const CLIENT_IP_SIGNATURE_HEADER = 'x-client-ip-sig';

/** The secret shared with the proxy. Same value the `/api` gate checks. */
function sharedSecret(): string | undefined {
  const secret = process.env.SOHAM_API_KEY?.trim();
  return secret ? secret : undefined;
}

export function signClientIp(ip: string, secret: string): string {
  return createHmac('sha256', secret).update(ip).digest('hex');
}

function signatureMatches(ip: string, signature: string, secret: string): boolean {
  const expected = signClientIp(ip, secret);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  // Length check first: timingSafeEqual throws on mismatched lengths.
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Socket-derived address, IPv4-mapped IPv6 normalised. */
export function socketIp(req: Request): string {
  return (req.ip ?? req.socket?.remoteAddress ?? 'unknown').replace(/^::ffff:/, '');
}

/**
 * The client address to attribute this request to.
 *
 * Signed header when there is one and it verifies; otherwise the socket address.
 * Never an unverified header — that is the whole point.
 */
export function resolveClientIp(req: Request): string {
  const claimed = req.headers[CLIENT_IP_HEADER];
  const signature = req.headers[CLIENT_IP_SIGNATURE_HEADER];
  const secret = sharedSecret();

  if (typeof claimed === 'string' && typeof signature === 'string' && secret) {
    const ip = claimed.trim();
    // Defense in depth: the signature covers the value, so a valid pair is
    // already trustworthy — but an oversized or empty value is never a client.
    if (ip.length > 0 && ip.length <= 64 && signatureMatches(ip, signature.trim(), secret)) {
      return ip;
    }
  }

  return socketIp(req);
}
