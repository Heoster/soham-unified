import type { Metadata } from 'next';
import { buildMetadata, PAGES } from '@/lib/seo-pages';

/** `/models` is a client component, so its metadata lives here. See features/layout.tsx. */
export const metadata: Metadata = buildMetadata(PAGES.models);

export default function ModelsLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
