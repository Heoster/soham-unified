import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/chat` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'Chat — Models, Auto Mode and Streaming',
  description: 'How the SOHAM composer works: streaming replies labelled with the model that wrote them, Auto routing versus a pinned model, and how to edit or retry.',
  path: '/documentation/chat',
  keywords: ['SOHAM chat', 'AI streaming replies', 'Auto model routing', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
