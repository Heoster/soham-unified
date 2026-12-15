import type { Metadata } from 'next';

/**
 * Internal model picker test page. Never indexed.
 *
 * The page is a client component and cannot export metadata itself, so it was
 * inheriting the root layout's `index, follow` — which put it in the same index
 * as the marketing pages. A thin server layout is the smallest way to say no.
 */
export const metadata: Metadata = {
  robots: { index: false, follow: false, nocache: true },
  alternates: { canonical: null },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
