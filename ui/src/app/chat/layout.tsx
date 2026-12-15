import type { Metadata } from 'next';
import { formatProviderList } from '@/lib/model-catalog';
import { buildMetadata } from '@/lib/seo-pages';

/**
 * `/chat` is intentionally absent from the sitemap: a crawler that reaches it
 * hits a sign-in wall, so listing it only teaches Google the site has thin
 * pages. The metadata stays, because people do find this URL and a shared link
 * needs a real title and preview.
 */
export const metadata: Metadata = {
  ...buildMetadata({
    title: 'AI Chat — Free Chat, Coding Help and Search',
    description: `Use SOHAM AI chat for coding help, web search, reasoning and everyday questions, with models from ${formatProviderList()}. Sign in to start.`,
    path: '/chat',
    keywords: ['SOHAM chat', 'free AI chat', 'AI coding help', 'AI web search'],
  }),
  robots: { index: false, follow: true },
};

export default function ChatLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
