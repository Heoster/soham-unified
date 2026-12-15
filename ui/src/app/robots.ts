import { MetadataRoute } from 'next';

const BASE = 'https://soham-ai.vercel.app';

/**
 * AI crawlers, named explicitly.
 *
 * ── Why this matters more than it looks ─────────────────────────────────────
 *
 * Being cited by ChatGPT, Perplexity, Gemini or Claude requires those systems to
 * have fetched the page. A `User-agent: *` rule technically covers their bots,
 * but several of them obey only an explicit group, and a wildcard with a long
 * Disallow list is exactly the shape an operator is tempted to tighten later
 * without knowing it cut off the answer engines.
 *
 * Naming them makes the intent visible: these are wanted. The same Disallow list
 * applies to them, because the reasons for it — sign-in walls and internal
 * tooling — have nothing to do with who is crawling.
 *
 * `OAI-SearchBot` and `ChatGPT-User` are separate from `GPTBot`: the first
 * indexes for ChatGPT search, the second fetches when a user asks about a URL.
 * Blocking one does not block the other, and blocking either removes the site
 * from that surface.
 */
const AI_CRAWLERS = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-Web',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Extended',
  'Applebot-Extended',
  'CCBot',
  'cohere-ai',
  'YouBot',
];

/**
 * Paths nobody should index.
 *
 * `/account` and friends are behind a sign-in wall, so a crawler that follows one
 * spends budget on a login screen. `/test-` covers internal harnesses that were
 * never meant to be public.
 */
const DISALLOW = [
  '/api/',
  '/_next/',
  '/account',
  '/account-settings',
  '/user-management',
  '/forgot-password',
  '/reset-password',
  '/test-',
  '/debug',
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/docs', '/docs/'],
        disallow: DISALLOW,
      },
      {
        // Explicit allow, same exclusions. Listed separately so that removing a
        // path from DISALLOW cannot accidentally also expose it to the bots a
        // site is most likely to be asked about.
        userAgent: AI_CRAWLERS,
        allow: ['/', '/docs', '/docs/'],
        disallow: DISALLOW,
      },
    ],
    sitemap: `${BASE}/sitemap.xml`,
    host: BASE,
  };
}
