/**
 * The quiet strip under an answer, checked for the two things transcripts got
 * wrong.
 *
 * 1. A degraded sign-in. The old copy promised that "your saved memory and
 *    history" had been skipped — which became untrue once the device's memory
 *    and the browser's own conversation are read on a degraded turn. What is
 *    genuinely missing is the *account's* stored copy.
 * 2. A fallback model. `autoRouted` was set from `fallbackTriggered`, so the
 *    only badge in the UI appeared exactly when a provider had failed. A backup
 *    now says so in one word, and plain auto-routing says nothing.
 *
 * No jsdom here (node environment): these render to static markup.
 */

import { describe, expect, it } from 'vitest';
// esbuild's JSX transform here is the classic one, so React must be in scope.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageMeta, formatResponseTime } from './message-meta';

describe('MessageMeta — degraded sign-in', () => {
  it('names what is actually missing: the account copy, not the device copy', () => {
    const html = renderToStaticMarkup(
      <MessageMeta modelUsed="groq-gpt-oss-20b" degradedLayers={['identity']} />,
    );
    // Markup escapes the apostrophe, so match around it.
    expect(html).toMatch(/sign-in couldn&#x27;t be verified/);
    expect(html).toMatch(/only what is saved on this device/i);
    expect(html).toMatch(/account&#x27;s saved memory was not read/i);
    // The promise this change retired.
    expect(html).not.toMatch(/skipped your saved memory and history/i);
  });

  it('keeps the documents wording for a document failure', () => {
    const html = renderToStaticMarkup(<MessageMeta degradedLayers={['documents']} />);
    expect(html).toMatch(/documents could not be searched/i);
  });

  it('renders nothing at all without telemetry', () => {
    expect(renderToStaticMarkup(<MessageMeta />)).toBe('');
  });
});

describe('MessageMeta — why this model answered', () => {
  it('labels a backup model in words a person understands', () => {
    const html = renderToStaticMarkup(
      <MessageMeta modelUsed="cloudflare-gpt-oss-20b" routeReason="fallback" responseTime="16107ms" />,
    );
    expect(html).toMatch(/backup model/i);
    expect(html).toContain('cloudflare-gpt-oss-20b');
    expect(html).toContain('16.1s');
  });

  it('stays silent for a routed answer — that is the normal case', () => {
    const html = renderToStaticMarkup(<MessageMeta modelUsed="groq-qwen3.8-27b" routeReason="auto" />);
    expect(html).not.toMatch(/backup model/i);
    expect(html).not.toMatch(/auto-routed/i);
  });

  it('says nothing extra when the requested model answered', () => {
    const html = renderToStaticMarkup(<MessageMeta modelUsed="gemini-3.6-flash" routeReason="requested" />);
    expect(html).not.toMatch(/backup model/i);
  });
});

describe('formatResponseTime', () => {
  it('reads in the unit that suits the number', () => {
    expect(formatResponseTime('634ms')).toBe('634ms');
    expect(formatResponseTime('1810ms')).toBe('1.8s');
    expect(formatResponseTime('16107ms')).toBe('16.1s');
    expect(formatResponseTime('95000ms')).toBe('1m 35s');
  });

  it('passes through anything it cannot parse', () => {
    expect(formatResponseTime('brisk')).toBe('brisk');
    expect(formatResponseTime(undefined)).toBeNull();
  });
});
