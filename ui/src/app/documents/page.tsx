'use client';

import {ProtectedRoute} from '@/hooks/use-auth';
import {DocumentsChat} from './documents-chat';

/**
 * `/documents` — chatting with your own files, on its own page.
 *
 * Behind `ProtectedRoute` because documents are keyed on a signed-in uid: there
 * is no anonymous version of "my files".
 */
export default function DocumentsPage() {
  return (
    <ProtectedRoute>
      <DocumentsChat />
    </ProtectedRoute>
  );
}
