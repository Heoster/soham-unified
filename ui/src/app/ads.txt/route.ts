/**
 * /ads.txt — the authorised-seller declaration AdSense requires.
 *
 * Google's crawler fetches this file to confirm that the publisher ID in the ad
 * tags on the site is authorised to sell its inventory. Without it, AdSense
 * reports "Earnings at risk — some of your ads may not be served", and the ads
 * that do serve can be limited. It is served from a route rather than a file in
 * /public so the publisher ID stays in one place (`lib/adsense.ts`) alongside
 * the ad unit and the loader URL.
 *
 * Deliberately plain text, not HTML: crawlers reject a page served as
 * text/html even when the body looks correct.
 */

import { ADSENSE_CLIENT } from '@/lib/adsense';

export const dynamic = 'force-static';

export function GET() {
  // ADSENSE_CLIENT is `ca-pub-…`; ads.txt wants the bare `pub-…` identifier.
  const publisherId = ADSENSE_CLIENT.replace(/^ca-/, '');
  const body = `google.com, ${publisherId}, DIRECT, f08c47fec0942fa0\n`;

  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
