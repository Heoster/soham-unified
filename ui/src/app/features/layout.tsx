import type { Metadata } from 'next';
import { buildMetadata, PAGES } from '@/lib/seo-pages';

/**
 * Metadata for `/features`.
 *
 * It lives in this layout rather than in `page.tsx` because the page is a
 * client component, and a `'use client'` file cannot export `metadata` — Next
 * ignores it silently. `buildMetadata` also guarantees the canonical, the OG
 * block and the Twitter card all say the same thing, which hand-written blocks
 * in this repo had already drifted away from.
 */
export const metadata: Metadata = buildMetadata(PAGES.features);

export default function FeaturesLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
