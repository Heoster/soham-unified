import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/api-reference` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'API Reference — Endpoints and Request Shapes',
  description: 'The SOHAM HTTP API: endpoints, request and response shapes, authentication, error codes and rate limits, with examples you can paste into a terminal.',
  path: '/documentation/api-reference',
  keywords: ['SOHAM API', 'AI API reference', 'AI chat API', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
