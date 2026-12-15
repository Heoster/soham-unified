import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/ai-models` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'AI Models — Providers, Auto Routing and Limits',
  description: "Which models SOHAM can route to, what Auto actually decides, how a provider's rate limit shows up, and how to pin a model when a specific one matters.",
  path: '/documentation/ai-models',
  keywords: ['SOHAM models', 'AI model routing', 'free AI models', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
