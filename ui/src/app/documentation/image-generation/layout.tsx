import type { Metadata } from 'next';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/documentation/image-generation` metadata.
 *
 * The page itself is a client component (it has interactive examples), and a
 * `'use client'` file cannot export `metadata` — Next ignores the export without
 * warning. This layout is the documented way to attach it.
 */
export const metadata: Metadata = buildMetadata({
  title: 'Image Generation — Describe It, Get It Drawn',
  description: 'Describe a picture in the composer and SOHAM generates it in the conversation. Prompt tips, what gets refused, and how the image is kept in the chat history.',
  path: '/documentation/image-generation',
  keywords: ['AI image generation', 'text to image AI', 'free AI image', 'CODEEX-AI'],
});

export default function Layout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
