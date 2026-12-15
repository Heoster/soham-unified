import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/math-solver` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'Maths Solver — Solve From a Photo, Step by Step',
  description: 'Photograph or upload an equation and SOHAM reads it, shows the recognised problem and works through it step by step. What it handles and where it struggles.',
  path: '/documentation/math-solver',
  keywords: ['AI maths solver', 'photo maths solver', 'solve equations from image', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
