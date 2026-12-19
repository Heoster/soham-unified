import type { Metadata } from 'next';

import { AgentConsole } from '@/components/agent/agent-console';

/**
 * A private console.
 *
 * ── Why nothing links here ─────────────────────────────────────────────────
 *
 * This page is deliberately unlisted: no navigation entry, no sitemap entry, no
 * card on any marketing page, and no mention in the chat UI. It is reached by
 * typing the URL, which is the right level of discoverability for a surface that
 * spends tokens and runs model-written code.
 *
 * `noindex, nofollow` is not the same as "secret" — anyone with the URL can use
 * it — but it does keep it out of search results, and it stops a crawler from
 * walking into a screen that costs money to render.
 *
 * ── Why it is under `/chat` ────────────────────────────────────────────────
 *
 * Because it belongs to the same product: the assistant is where a person asks
 * something, and this is where a question becomes a body of work. The chat layout
 * contributes no chrome, so this page owns the whole viewport.
 */
export const metadata: Metadata = {
  title: 'Console',
  robots: { index: false, follow: false, nocache: true },
};

export default function AgentPage() {
  return <AgentConsole />;
}
