import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/pwa` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'Progressive Web App — Install, Offline, Updates',
  description: "What SOHAM's PWA layer does: install to the home screen, launch without browser chrome, cache the shell for a weak connection, and how updates arrive.",
  path: '/documentation/pwa',
  keywords: ['SOHAM PWA', 'AI web app offline', 'install AI app', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
