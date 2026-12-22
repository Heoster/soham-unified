/**
 * `NEXT_PUBLIC_*` is inlined into the browser bundle. Nothing secret may wear
 * that prefix.
 *
 * The concrete mistake this catches: `env-config.ts` read
 * `NEXT_PUBLIC_ELEVENLABS_API_KEY`. Nothing used it, so nothing leaked — but the
 * name is the whole bug. The day someone sets that variable, a billable
 * provider key ships to every visitor and cannot be recalled from a CDN.
 *
 * Firebase's web `apiKey`, the Supabase anon key, reCAPTCHA site keys and ad
 * client ids are *designed* to be public, so they are allow-listed by name and
 * the list is the documentation of that decision.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd(); // `ui/`

/** Public by design — each one ships in the bundle anyway, and is meant to. */
const PUBLIC_BY_DESIGN = [
  'NEXT_PUBLIC_FIREBASE_API_KEY',
  'NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN',
  'NEXT_PUBLIC_FIREBASE_PROJECT_ID',
  'NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET',
  'NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID',
  'NEXT_PUBLIC_FIREBASE_APP_ID',
  'NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID',
  'NEXT_PUBLIC_FIREBASE_VAPID_KEY',
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'NEXT_PUBLIC_RECAPTCHA_V3_SITE_KEY',
  'NEXT_PUBLIC_TURNSTILE_SITE_KEY',
  'NEXT_PUBLIC_SERVER_URL',
  'NEXT_PUBLIC_SITE_URL',
  'NEXT_PUBLIC_APP_URL',
  'NEXT_PUBLIC_GOOGLE_MAPS_API_KEY',
  'NEXT_PUBLIC_ADSENSE_CLIENT',
  'NEXT_PUBLIC_GA_ID',
  'NEXT_PUBLIC_SENTRY_DSN',
  'NEXT_PUBLIC_POSTHOG_KEY',
  'NEXT_PUBLIC_POSTHOG_HOST',
  'NEXT_PUBLIC_CLARITY_ID',
  /*
   * A development switch that signs a preview build in as a demo user. Gated on
   * `NODE_ENV !== 'production'`, and the server verifies tokens itself, so it
   * cannot grant access to anything private — it only skips the sign-in screen
   * while developing.
   */
  'NEXT_PUBLIC_DEV_FAKE_AUTH',
  /*
   * Also development-only: plays canned answers from `/api/chat-demo` when the
   * backend is not running. Both the flag and the route are gated on
   * `NODE_ENV !== 'production'`.
   */
  'NEXT_PUBLIC_CHAT_DEMO',
];

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry)) files.push(full);
  }
  return files;
}

describe('no secret under a NEXT_PUBLIC_ name', () => {
  it('every NEXT_PUBLIC_ variable read by the app is public by design', () => {
    const offenders: string[] = [];
    const seen = new Set<string>();

    for (const file of sourceFiles(join(ROOT, 'src'))) {
      const text = readFileSync(file, 'utf8');
      /*
       * Reads only, not mentions: comments and docblocks legitimately talk about
       * `NEXT_PUBLIC_FIREBASE_*` as a family, and matching prose would fail on
       * the documentation instead of on the code.
       */
      for (const match of text.matchAll(/process\.env\.(NEXT_PUBLIC_[A-Z0-9_]+)/g)) {
        const name = match[1];
        seen.add(name);
        if (!PUBLIC_BY_DESIGN.includes(name)) {
          offenders.push(`${relative(ROOT, file)} → ${name}`);
        }
      }
    }

    expect(offenders, 'a NEXT_PUBLIC_ name that is not allow-listed').toEqual([]);
    // Guard against the scan silently finding nothing.
    expect(seen.size).toBeGreaterThan(3);
  });

  it('the allow-list itself carries no obviously secret name', () => {
    for (const name of PUBLIC_BY_DESIGN) {
      expect(name).not.toMatch(/(SECRET|PRIVATE|SERVICE_ROLE|ADMIN|PASSWORD|_SKEY)/);
    }
  });
});
