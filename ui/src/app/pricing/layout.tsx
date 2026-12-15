import type { Metadata } from 'next';
import { buildMetadata, PAGES } from '@/lib/seo-pages';

/** `/pricing` metadata. See features/layout.tsx for why it is not in page.tsx. */
export const metadata: Metadata = buildMetadata(PAGES.pricing);

export default function PricingLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
