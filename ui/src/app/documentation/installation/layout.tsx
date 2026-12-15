import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/installation` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'Install SOHAM on Phone and Desktop',
  description: 'Install SOHAM as an app in Chrome, Edge, Safari or on Android and iOS. Step-by-step from the browser menu, no store download, works offline for the shell.',
  path: '/documentation/installation',
  keywords: ['install SOHAM', 'SOHAM PWA', 'add to home screen AI', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
