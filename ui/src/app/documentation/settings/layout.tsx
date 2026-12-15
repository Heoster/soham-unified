import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/settings` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'Settings — Models, Voice, Appearance and Data',
  description: 'Every SOHAM setting in one place: default model, response tone, voice output, text size, memory injection, and where those choices are stored.',
  path: '/documentation/settings',
  keywords: ['SOHAM settings', 'AI chat settings', 'AI voice settings', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
