/**
 * Document RAG — types and API client
 *
 * The backend exposes four endpoints under /api/documents:
 *   POST   /api/documents/upload      multipart/form-data  { file, userId }
 *   GET    /api/documents?userId=     → { documents, count }
 *   GET    /api/documents/:id?userId= → { document }
 *   DELETE /api/documents/:id?userId= → { deleted, id }
 *
 * All calls go through the Next.js proxy at /api/documents/[...path]
 * so the SOHAM_API_KEY never touches the browser.
 */

export interface DocumentRecord {
  id: string;
  userId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  chunkCount: number;
  status: 'processing' | 'ready' | 'failed';
  error?: string;
  truncated?: boolean;
  createdAt: string;
}

/** MIME types accepted by the backend RAG ingest pipeline. */
export const ACCEPTED_DOC_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'text/xml',
  'application/xml',
  'text/html',
  'text/rtf',
] as const;

/** File extensions shown in the <input accept=""> attribute. */
export const ACCEPTED_DOC_EXTENSIONS =
  '.pdf,.docx,.txt,.md,.markdown,.csv,.json,.xml,.log,.yaml,.yml,.html,.htm,.rtf';

export function isDocumentFile(file: File): boolean {
  return (
    ACCEPTED_DOC_TYPES.includes(file.type as typeof ACCEPTED_DOC_TYPES[number]) ||
    /\.(pdf|docx|txt|md|markdown|csv|json|xml|log|yaml|yml|html|htm|rtf)$/i.test(file.name)
  );
}

export function docStatusLabel(status: DocumentRecord['status']): string {
  return status === 'ready' ? 'Ready' : status === 'processing' ? 'Processing…' : 'Failed';
}

export function docStatusColor(status: DocumentRecord['status']): string {
  return status === 'ready'
    ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
    : status === 'processing'
    ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
    : 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300';
}

// ─── API client (browser → Next.js proxy → backend) ──────────────────────────

const BASE = '/api/documents';

export async function apiListDocuments(userId: string): Promise<DocumentRecord[]> {
  const res = await fetch(`${BASE}?userId=${encodeURIComponent(userId)}`);
  if (!res.ok) throw new Error(`List failed: ${res.status}`);
  const data = await res.json();
  return data.documents ?? [];
}

export async function apiUploadDocument(
  file: File,
  userId: string,
  onProgress?: (pct: number) => void,
): Promise<DocumentRecord> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', file);
    form.append('userId', userId);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${BASE}/upload`);

    if (onProgress) {
      xhr.upload.onprogress = e => {
        if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
      };
    }

    xhr.onload = () => {
      if (xhr.status === 201 || xhr.status === 200) {
        try {
          const data = JSON.parse(xhr.responseText);
          resolve(data.document);
        } catch {
          reject(new Error('Invalid upload response'));
        }
      } else {
        try {
          const err = JSON.parse(xhr.responseText);
          reject(new Error(err.message || err.error || `Upload failed: ${xhr.status}`));
        } catch {
          reject(new Error(`Upload failed: ${xhr.status}`));
        }
      }
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.send(form);
  });
}

export async function apiDeleteDocument(id: string, userId: string): Promise<void> {
  const res = await fetch(`${BASE}/${encodeURIComponent(id)}?userId=${encodeURIComponent(userId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error(`Delete failed: ${res.status}`);
}
