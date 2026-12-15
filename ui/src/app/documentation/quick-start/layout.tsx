import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/quick-start` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'Quick Start — First Chat in 2 Minutes',
  description: 'Set up SOHAM and get a first answer: sign in with Google or email, pick a model or leave Auto on, and send your first message. Two minutes, no setup.',
  path: '/documentation/quick-start',
  keywords: ['SOHAM quick start', 'how to use SOHAM', 'SOHAM first chat', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
