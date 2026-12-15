import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/security` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'Security and Privacy — How Data Is Handled',
  description: 'What SOHAM stores and where: chats in your browser, sign-in through Firebase, messages sent to the provider writing the reply, and what is never collected.',
  path: '/documentation/security',
  keywords: ['AI security', 'AI privacy', 'SOHAM data handling', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
