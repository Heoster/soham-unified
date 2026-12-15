import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/commands` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'Slash Commands — /search, /define, /solve',
  description: 'Every slash command SOHAM understands, what each one does, and when typing it beats asking in plain words. Includes /search, /define, /translate and /solve.',
  path: '/documentation/commands',
  keywords: ['SOHAM slash commands', 'AI slash commands', '/search command', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
