import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/api` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'API — Authentication and Streaming Responses',
  description: 'Authenticate against the SOHAM API, stream a chat completion, and handle the error codes. Includes a minimal request and the shape of a streamed chunk.',
  path: '/documentation/api',
  keywords: ['SOHAM API auth', 'AI streaming API', 'AI API tokens', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
