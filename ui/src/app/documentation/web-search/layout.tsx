import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/web-search` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'Web Search — Cited Answers You Can Check',
  description: 'How SOHAM searches the web before answering, which queries trigger it automatically, and why every source is linked under the reply for you to check.',
  path: '/documentation/web-search',
  keywords: ['AI web search', 'AI cited answers', 'SOHAM search', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
