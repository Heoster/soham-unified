import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/faq` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'Documentation FAQ — Common Setup Questions',
  description: 'Answers to the setup questions that come up most: a model that will not answer, search returning nothing, a PDF that fails to upload and voice not working.',
  path: '/documentation/faq',
  keywords: ['SOHAM docs FAQ', 'AI chat troubleshooting', 'SOHAM help', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
