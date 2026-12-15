import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/pdf-analysis` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'PDF Analyzer — Ask Questions About a Document',
  description: 'Upload a PDF and ask questions about it. How the file is read, what size limits apply, how answers cite the page they came from, and what is not supported.',
  path: '/documentation/pdf-analysis',
  keywords: ['AI PDF analyzer', 'chat with PDF', 'PDF question answering', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
