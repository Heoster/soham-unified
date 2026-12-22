import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { checkRateLimit, getClientIp, LIMITS } from '@/lib/rate-limiter';

// ── Allowed origins ──────────────────────────────────────────────────────────
const ALLOWED_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:8080',
  'https://soham-ai.vercel.app',
  'https://codeex-ai.netlify.app',
  process.env.NEXT_PUBLIC_APP_URL,
  process.env.NEXT_PUBLIC_SITE_URL,
  process.env.NEXT_PUBLIC_SERVER_URL,
  process.env.SERVER_URL,
  process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
].filter(Boolean) as string[];

// ── Vercel Toolbar ───────────────────────────────────────────────────────────
// Vercel injects its toolbar (comments and feedback, loaded from
// https://vercel.live/_next-live/feedback/feedback.js) into preview
// deployments, and into production ones too unless it's switched off in the
// project settings. Without these sources the CSP below blocks it. They're the
// ones Vercel lists under "Using a Content Security Policy":
// https://vercel.com/docs/vercel-toolbar/managing-toolbar
// Only added when running on Vercel; local and self-hosted builds never load it.
const ON_VERCEL = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
const VERCEL_TOOLBAR_SOURCES: Record<string, string | undefined> = {
  'script-src': 'https://vercel.live',
  'style-src': 'https://vercel.live',
  'font-src': 'https://vercel.live https://assets.vercel.com',
  'img-src': 'https://vercel.live https://vercel.com',
  'connect-src': 'https://vercel.live wss://ws-us3.pusher.com',
  'frame-src': 'https://vercel.live',
};

function withVercelToolbar(directive: string): string {
  const extra = VERCEL_TOOLBAR_SOURCES[directive.split(' ')[0]];
  return ON_VERCEL && extra ? `${directive} ${extra}` : directive;
}

// ── Security headers applied to every response ───────────────────────────────
const SECURITY_HEADERS: Record<string, string> = {
  // Prevent clickjacking. This is the ONLY place X-Frame-Options is set:
  // vercel.json used to emit a `DENY` on /(.*) as well, and because a browser
  // honours the stricter of two X-Frame-Options values, that silently defeated
  // this one. Keep it in middleware so it can react to the environment.
  'X-Frame-Options': 'SAMEORIGIN',
  // Stop MIME sniffing
  'X-Content-Type-Options': 'nosniff',
  // XSS protection (legacy browsers)
  'X-XSS-Protection': '1; mode=block',
  // Referrer policy — don't leak full URL to third parties
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  // Permissions policy — disable unused browser features
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=(), payment=()',
  // HSTS — force HTTPS for 1 year (only in production)
  ...(process.env.NODE_ENV === 'production'
    ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload' }
    : {}),
  // Content Security Policy
  'Content-Security-Policy': [
    "default-src 'self'",
    // Scripts: self + Vercel analytics + Google Analytics + Firebase/Google APIs
    // apis.google.com is required for Firebase Auth Google Sign-In (loads api.js)
    // www.gstatic.com is required by the FCM worker: /firebase-messaging-sw.js
    // pulls firebase-app-compat.js and firebase-messaging-compat.js from there
    // with importScripts. Without it the worker throws on load, registration
    // fails, and getToken() reports failed-service-worker-registration.
    /*
     * AdSense, again — but this list is the one that made Auto Ads fail.
     *
     * Auto Ads does not stop at the loader. It pulls slot-selection code from
     * `adservice.google.com`, creatives and the tag itself from
     * `*.googlesyndication.com` (`tpc.`, `securepubads.`), and its own
     * consent/measurement shims from `googleads.g.doubleclick.net`. With only
     * `pagead2` allowed, the loader fetched, then every subresource it needed was
     * refused — which in the console looks like a blocked script and in the
     * AdSense dashboard looks like an account serving no ads.
     *
     * Wildcards where Google rotates hostnames: hardcoding today's numbered
     * endpoints is how this breaks again next quarter.
     */
    /*
     * `'unsafe-eval'` is here for exactly one feature: the code runner
     * (`src/lib/agent/tools.ts`) executes user-supplied JavaScript inside a
     * Worker via `new Function`, and a Worker inherits this policy for eval.
     * Removing it would silently break "run this code" while leaving the rest of
     * the app looking fine.
     *
     * The mitigation is not the CSP, it is the sandbox: the code runs in a
     * separate Worker with console capture, a hard timeout and terminate() as
     * the only way to stop a runaway loop, and it has no access to the document,
     * cookies or storage beyond what a Worker has.
     *
     * `'unsafe-inline'` remains because Next's App Router bootstrap is inline and
     * AdSense injects its own inline loader; a nonce migration is possible
     * (`'nonce-…' 'strict-dynamic'`) but must be verified against ads and the PWA
     * worker in a browser, not guessed at. Tracked in the audit rather than
     * flipped on blind.
     */
    withVercelToolbar("script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.googletagmanager.com https://www.google-analytics.com https://va.vercel-scripts.com https://apis.google.com https://accounts.google.com https://www.gstatic.com https://pagead2.googlesyndication.com https://*.googlesyndication.com https://googleads.g.doubleclick.net https://*.doubleclick.net https://adservice.google.com https://tpc.googlesyndication.com https://fundingchoicesmessages.google.com https://*.adtrafficquality.google https://www.google.com"),
    // Styles: self + inline (needed for Tailwind) + Google Fonts
    withVercelToolbar("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com"),
    // Fonts
    withVercelToolbar("font-src 'self' https://fonts.gstatic.com"),
    /*
     * Images: self + data URIs + Supabase storage + Firebase + external CDNs +
     * the image generator's own host.
     *
     * `image.pollinations.ai` is missing from this list and had to be added: the
     * pipeline returns `https://image.pollinations.ai/prompt/...` for every
     * generated picture (`ui/src/lib/soham-image-pipeline.ts` and the server's
     * copy), so our own policy blocked every image we generated. The browser
     * reports it as "Loading the image … violates the following Content Security
     * Policy directive: img-src …" one line per image, which is what filled the
     * console. The other providers (Cloudflare FLUX, HuggingFace) hand back
     * base64 `data:` URLs, which the `data:` source already covers.
     */
    withVercelToolbar(
      /*
       * `https://*.adtrafficquality.google` is the one ad host that arrives as an
       * *image*, not a script: Auto Ads' SODAR viewability beacon is a
       * renderless 1×1 `pagead/sodar?…` gif fired from an ad iframe. It was
       * listed in `script-src`, `frame-src` and `connect-src` but not here, so
       * the beacon was blocked and the browser logged a CSP violation on every
       * page that showed an ad. Blocking it is not harmless: it is how the
       * network decides an impression was actually seen, so a blocked beacon
       * discounts impressions and can starve the account of ad fill.
       */
      "img-src 'self' data: blob: https://*.supabase.co https://*.googleapis.com https://*.googleusercontent.com https://soham-ai.vercel.app https://lh3.googleusercontent.com https://i.ytimg.com https://img.youtube.com https://image.pollinations.ai https://pagead2.googlesyndication.com https://*.googlesyndication.com https://*.g.doubleclick.net https://*.google.com https://*.adtrafficquality.google"
    ),
    // Media (audio/video)
    "media-src 'self' blob: data:",
    // API connections — includes Firebase Auth endpoints
    withVercelToolbar([
      "connect-src 'self'",
      'https://*.supabase.co',
      'https://soham-backend-dwpp.onrender.com',
      'https://www.google-analytics.com',
      'https://va.vercel-scripts.com',
      'https://api.groq.com',
      'https://generativelanguage.googleapis.com',
      'https://api-inference.huggingface.co',
      'https://openrouter.ai',
      'https://api.cerebras.ai',
      'https://identitytoolkit.googleapis.com',
      'https://securetoken.googleapis.com',
      // Cloud Messaging. getToken() talks to fcmregistrations.googleapis.com to
      // register the browser's endpoint, and to firebaseinstallations.googleapis.com
      // for the FIS auth token it sends with it. A push arrives over the push
      // service's own connection, not through connect-src.
      'https://fcmregistrations.googleapis.com',
      'https://firebaseinstallations.googleapis.com',
      'https://fcm.googleapis.com',
      'https://accounts.google.com',
      'https://apis.google.com',
      'https://www.youtube.com',
      'https://www.youtube-nocookie.com',
      // AdSense. The loader fetches its own chunks from pagead2, reports
      // impressions to googleads.g.doubleclick.net, and the consent message
      // (funding choices) talks to fundingchoicesmessages.google.com. Without
      // these the script loads and then fails every request it makes, which
      // looks exactly like "ads are not working".
      'https://pagead2.googlesyndication.com',
      'https://googleads.g.doubleclick.net',
      'https://fundingchoicesmessages.google.com',
      'https://*.googlesyndication.com',
      /*
       * Auto Ads asks `adservice.google.com` which slots to select, and posts
       * click/measurement pings to `*.doubleclick.net`. Both were missing, and
       * a blocked selection call is indistinguishable from "no ads available".
       */
      'https://adservice.google.com',
      'https://*.doubleclick.net',
      'https://www.google.com',
      /*
       * Traffic-quality (SODAR) verification. AdSense calls
       * `ep1.adtrafficquality.google/getconfig/sodar` on page view to check the
       * visit is not invalid traffic; when that beacon is blocked the
       * impression can be discounted as unverified, which looks like "ads are
       * running but earning nothing".
       *
       * Wildcarded because Google adds numbered endpoints (ep1, ep2, …) without
       * notice — hardcoding `ep1` is what would break next.
       */
      'https://*.adtrafficquality.google',
      'wss://*.supabase.co',
    ].join(' ')),
    // Workers (for PWA service worker)
    "worker-src 'self' blob:",
    // Frames — Firebase Auth uses iframes for Google Sign-In, and chat replies
    // play YouTube videos inline (privacy-enhanced embeds: youtube-nocookie).
    withVercelToolbar(
      "frame-src https://accounts.google.com https://*.firebaseapp.com https://www.youtube-nocookie.com https://www.youtube.com https://googleads.g.doubleclick.net https://*.doubleclick.net https://tpc.googlesyndication.com https://*.googlesyndication.com https://fundingchoicesmessages.google.com https://www.google.com https://*.adtrafficquality.google"
    ),
    // Object/embed
    "object-src 'none'",
    // Base URI — stops a injected <base> from rewriting every relative URL.
    "base-uri 'self'",
    // Form action — a form cannot be retargeted at an attacker's collector.
    "form-action 'self' https://accounts.google.com",
    /*
     * Frame ancestors is the modern replacement for X-Frame-Options, which is
     * still sent above for older browsers. `'self'` matches that policy: our own
     * pages may frame us (the doc previews do), nobody else may.
     */
    "frame-ancestors 'self'",
    /*
     * Upgrade any http:// subresource to https:// in production. Cheap, and it
     * removes the mixed-content window on a page that embeds third-party
     * frames.
     */
    ...(process.env.NODE_ENV === 'production' ? ["upgrade-insecure-requests"] : []),
  ].join('; '),
};

// ── Route-specific rate limit config ─────────────────────────────────────────
function getRateLimitConfig(pathname: string) {
  if (pathname.startsWith('/api/chat')) return LIMITS.chat;
  if (pathname.startsWith('/api/generate-image')) return LIMITS.imageGen;
  if (pathname.startsWith('/api/tts')) return LIMITS.tts;
  if (pathname.startsWith('/api/transcribe')) return LIMITS.transcribe;
  if (pathname.startsWith('/api/web-search')) return LIMITS.webSearch;
  if (pathname.startsWith('/api/community')) return LIMITS.communityPost;
  if (pathname.startsWith('/api/ai/play-video')) return LIMITS.videoSearch;
  return LIMITS.general;
}

// ── Middleware ────────────────────────────────────────────────────────────────
export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const response = NextResponse.next();

  // 1. Apply security headers to ALL responses
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    response.headers.set(key, value);
  }

  // 2. Handle API routes
  if (pathname.startsWith('/api/')) {
    // CORS
    const origin = request.headers.get('origin');
    if (origin && ALLOWED_ORIGINS.includes(origin)) {
      response.headers.set('Access-Control-Allow-Origin', origin);
      response.headers.set('Vary', 'Origin');
    }
    response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    response.headers.set('Access-Control-Max-Age', '86400');

    // Preflight
    if (request.method === 'OPTIONS') {
      return new NextResponse(null, { status: 204, headers: response.headers });
    }

    // Rate limiting (skip health checks and OPTIONS)
    if (request.method !== 'OPTIONS' && !pathname.startsWith('/api/health')) {
      const ip = getClientIp(request);
      const config = getRateLimitConfig(pathname);
      const result = checkRateLimit(ip, config);

      response.headers.set('X-RateLimit-Limit', String(config.limit));
      response.headers.set('X-RateLimit-Remaining', String(result.remaining));
      response.headers.set('X-RateLimit-Reset', String(Math.ceil(result.resetAt / 1000)));

      if (!result.success) {
        return NextResponse.json(
          {
            error: 'RATE_LIMITED',
            message: 'Too many requests. Please slow down.',
            retryAfterMs: result.retryAfterMs,
            retryAfterSeconds: Math.ceil(result.retryAfterMs / 1000),
          },
          {
            status: 429,
            headers: {
              ...Object.fromEntries(response.headers.entries()),
              'Retry-After': String(Math.ceil(result.retryAfterMs / 1000)),
              'Content-Type': 'application/json',
            },
          }
        );
      }
    }
  }

  return response;
}

export const config = {
  matcher: [
    // Apply to all routes except:
    // - Next.js internals (_next/static, _next/image)
    // - Static files (images, fonts, icons)
    // - Service workers. Both are fetched by the browser's worker machinery,
    //   not by a page: rate limiting them by IP means a shared connection can
    //   429 the SW and leave a device with no push and no offline cache. They
    //   also need the CSP lifted — a worker inherits it, and `default-src 'self'`
    //   with no worker-src for the FCM worker would forbid the gstatic
    //   importScripts it depends on. The paths are listed explicitly below.
    // - SEO files (sitemap.xml, robots.txt) — must be served as clean XML/text
    '/((?!_next/static|_next/image|favicon.ico|sitemap\\.xml|sitemap-.*\\.xml|robots\\.txt|sw\\.js|firebase-messaging-sw\\.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?|ttf|otf|xml|txt)).*)',
  ],
};
