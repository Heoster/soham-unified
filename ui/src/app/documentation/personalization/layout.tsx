import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/personalization` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'Personalization — Memory and Response Style',
  description: 'How SOHAM personalises replies: the memory store, what gets saved, how to view or delete a memory, and how tone and length preferences change output.',
  path: '/documentation/personalization',
  keywords: ['AI personalization', 'AI memory feature', 'AI response tone', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
