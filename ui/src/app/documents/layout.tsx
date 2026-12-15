import type {Metadata} from 'next';

import {buildMetadata} from '@/lib/seo-pages';

/**
 * `/documents` — the page for chatting with your own files.
 *
 * This is a separate route on purpose. Document chat used to be a panel inside
 * `/chat`, opened from the sidebar, and every chat turn on that screen was
 * quietly searched against the user's uploaded documents whether they wanted it
 * or not. Two different jobs — "answer my question" and "answer from my files"
 * — shared one composer, and the only sign that a document was involved in a
 * given reply was a small "3 docs" note.
 *
 * Here the document *is* the screen. Nothing is retrieved by accident, because
 * this page is the only place a question is asked of a document.
 *
 * Not indexed: like `/chat`, reaching it requires signing in, so a crawler that
 * follows a link here hits an auth wall. The metadata is still real, because
 * people share links to it.
 */
export const metadata: Metadata = {
  ...buildMetadata({
    title: 'Chat with your documents — PDF, DOCX and notes',
    description:
      'Upload a PDF, Word file or notes and ask SOHAM questions about it. Answers come from your own documents, on a page kept separate from normal chat.',
    path: '/documents',
    keywords: [
      'chat with PDF',
      'ask questions about a document',
      'PDF AI chat',
      'document question answering',
      'SOHAM documents',
    ],
  }),
  robots: {index: false, follow: true},
};

export default function DocumentsLayout({children}: {children: React.ReactNode}) {
  return <>{children}</>;
}
