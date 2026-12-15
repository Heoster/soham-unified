'use client';

/**
 * useDocuments — the document list behind the chat's RAG.
 *
 * Owns three things the UI should not have to think about:
 *   • loading the list once per signed-in user, and again when asked
 *   • uploading one file at a time, keeping a per-file error so a bad file
 *     fails on its own row instead of wiping the list
 *   • optimistic delete, putting the row back if the server refuses
 *
 * Uploads are deliberately serial. A PDF ingest costs the backend up to three
 * minutes of parsing and embedding; firing four at once from a phone is how a
 * shared rate limit gets exhausted and every one of them fails.
 */

import {useCallback, useEffect, useRef, useState} from 'react';
import {
  readDocument,
  readDocuments,
  documentRejectionReason,
  type ChatDocument,
} from '@/lib/chat-documents';

export type UploadState = {
  /** Local id — the file never gets a server id when the upload fails. */
  key: string;
  name: string;
  sizeBytes: number;
  error?: string;
};

type ListResponse = { documents?: unknown; message?: string };
type UploadResponse = { document?: unknown; message?: string };

function messageOf(body: unknown, fallback: string): string {
  const entry = (body ?? {}) as Record<string, unknown>;
  return typeof entry.message === 'string' && entry.message.trim() ? entry.message.trim() : fallback;
}

export function useDocuments(userId: string | undefined) {
  const [documents, setDocuments] = useState<ChatDocument[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState<UploadState | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Guards against a response landing after the user has signed out or
  // switched accounts, which would put one user's documents on another's
  // screen for a frame.
  const activeUser = useRef<string | undefined>(userId);
  activeUser.current = userId;

  const refresh = useCallback(async () => {
    const current = userId;
    if (!current) {
      setDocuments([]);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      /*
       * `sohamFetch` attaches the ID token; `userId` stays because the backend
       * takes it as a claim and checks it against that token (403 if they
       * disagree). Without the token this is a 401, which is the bug this fixes.
       */
      const {sohamFetch} = await import('@/lib/soham-fetch');
      const res = await sohamFetch(`/documents?userId=${encodeURIComponent(current)}`, {
        method: 'GET',
      });
      const body = (await res.json().catch(() => null)) as ListResponse | null;
      if (activeUser.current !== current) return;

      if (!res.ok) {
        setError(messageOf(body, 'Could not load your documents.'));
        setDocuments([]);
        return;
      }
      setDocuments(readDocuments(body?.documents));
    } catch {
      if (activeUser.current !== current) return;
      setError('Could not load your documents. Check your connection.');
      setDocuments([]);
    } finally {
      if (activeUser.current === current) setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /**
   * Upload one file. Resolves true when it was accepted, so the caller can
   * clear its input; the row itself appears in `documents` after the refresh.
   */
  const upload = useCallback(
    async (file: File): Promise<boolean> => {
      if (!userId) {
        setError('Sign in to add documents.');
        return false;
      }

      // Checked here as well as on the server: a 12 MB pick should fail before
      // the user waits on the upload.
      const rejection = documentRejectionReason(file);
      if (rejection) {
        setUploading({key: 'local', name: file.name, sizeBytes: file.size, error: rejection});
        return false;
      }

      const key = `${file.name}-${file.size}-${Date.now()}`;
      setUploading({key, name: file.name, sizeBytes: file.size});
      setError(null);

      try {
        const form = new FormData();
        form.append('file', file, file.name);
        form.append('userId', userId);

        /*
         * No manual Content-Type: the browser must set it so the multipart
         * boundary matches the body it encoded.
         */
        const {sohamFetch} = await import('@/lib/soham-fetch');
        const res = await sohamFetch('/documents/upload', {method: 'POST', body: form});
        const body = (await res.json().catch(() => null)) as UploadResponse | null;

        if (!res.ok) {
          setUploading({
            key,
            name: file.name,
            sizeBytes: file.size,
            error: messageOf(body, 'That file could not be processed.'),
          });
          return false;
        }

        const created = readDocument(body?.document);
        if (created) {
          // Show it immediately; the refresh below reconciles with the server.
          setDocuments(previous => [created, ...previous.filter(doc => doc.id !== created.id)]);
        }
        setUploading(null);
        void refresh();
        return true;
      } catch {
        setUploading({
          key,
          name: file.name,
          sizeBytes: file.size,
          error: 'Upload failed. Check your connection and try again.',
        });
        return false;
      }
    },
    [userId, refresh]
  );

  const dismissUploadError = useCallback(() => setUploading(null), []);

  /** Delete, removing the row first and restoring it if the server refuses. */
  const remove = useCallback(
    async (id: string): Promise<boolean> => {
      if (!userId) return false;

      const previous = documents;
      setDeletingId(id);
      setError(null);
      setDocuments(list => list.filter(doc => doc.id !== id));

      try {
        const {sohamFetch} = await import('@/lib/soham-fetch');
        const res = await sohamFetch(
          `/documents/${encodeURIComponent(id)}?userId=${encodeURIComponent(userId)}`,
          {method: 'DELETE'}
        );
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          setDocuments(previous);
          setError(messageOf(body, 'That document could not be deleted.'));
          return false;
        }
        return true;
      } catch {
        setDocuments(previous);
        setError('Could not delete that document. Check your connection.');
        return false;
      } finally {
        setDeletingId(null);
      }
    },
    [documents, userId]
  );

  return {
    documents,
    loading,
    uploading,
    deletingId,
    error,
    refresh,
    upload,
    remove,
    dismissUploadError,
  };
}
