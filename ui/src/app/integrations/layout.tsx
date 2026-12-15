import type { Metadata } from 'next';
import { buildMetadata, PAGES } from '@/lib/seo-pages';

/** `/integrations` is a client component, so its metadata lives here. */
export const metadata: Metadata = buildMetadata(PAGES.integrations);

export default function IntegrationsLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
