/**
 * chat-documents — the browser's view of the backend's Document RAG.
 *
 * The backend already ingests a file, chunks it, embeds it and stores the
 * chunks in Upstash Vector under `namespace = 'docs' AND user_id = …`. On every
 * chat turn the orchestrator runs `searchDocuments(userId, message, 4)` in
 * parallel with the other layers and injects the best chunks as a "Your
 * documents" context block. None of that needed building — what was missing was
 * any way for a person to put a document in, see what is in there, and take it
 * out again.
 *
 * This module is that missing half. It talks only to the Next.js proxy routes
 * in `src/app/api/documents/`, never to the backend directly, so the SOHAM API
 * key stays on the server.
 *
 * Nothing here trusts the wire. A document record is read field by field, a
 * missing count becomes 0 rather than `undefined` reaching a `.toFixed()`, and
 * a record with no id is dropped — one malformed row must not blank the list.
 */

/** Backend cap on a single upload; mirrored so the UI can refuse early. */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024; // 10 MB

/**
 * Extensions the backend will accept. Kept in sync with `ALLOWED_EXTENSIONS` in
 * the backend's `routes/documents.ts`; the file input uses it for the picker
 * filter and we check it again before uploading, because a picker filter is a
 * convenience and not a guarantee.
 */
export const DOCUMENT_EXTENSIONS = [
  '.pdf',
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.json',
  '.xml',
  '.log',
  '.yaml',
  '.yml',
  '.docx',
  '.html',
  '.htm',
  '.rtf',
] as const;

/** What the picker accepts, e.g. ".pdf,.txt,…". */
export const DOCUMENT_ACCEPT = DOCUMENT_EXTENSIONS.join(',');

export type DocumentStatus = 'processing' | 'ready' | 'failed';

export type ChatDocument = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  chunkCount: number;
  status: DocumentStatus;
  error?: string;
  /** The backend truncated the file (over ~400 pages or 400 chunks). */
  truncated?: boolean;
  createdAt: string;
};

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function num(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function status(value: unknown): DocumentStatus {
  return value === 'ready' || value === 'failed' || value === 'processing' ? value : 'processing';
}

/** Read one document record off the wire. Null when it has no usable id. */
export function readDocument(raw: unknown): ChatDocument | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;

  const id = str(entry.id).trim();
  if (!id) return null;

  const name = str(entry.name).trim();
  const error = str(entry.error).trim();

  return {
    id,
    name: (name || 'Untitled document').slice(0, 240),
    mimeType: str(entry.mimeType, 'application/octet-stream'),
    sizeBytes: num(entry.sizeBytes),
    chunkCount: num(entry.chunkCount),
    status: status(entry.status),
    ...(error ? { error: error.slice(0, 300) } : {}),
    ...(entry.truncated === true ? { truncated: true } : {}),
    createdAt: str(entry.createdAt, new Date(0).toISOString()),
  };
}

/** Read a document array, dropping unreadable rows. */
export function readDocuments(raw: unknown): ChatDocument[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatDocument[] = [];
  for (const entry of raw) {
    const doc = readDocument(entry);
    if (doc) out.push(doc);
  }
  return out;
}

/** 1.4 MB → "1.4 MB". Used in the list rows. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * The extension check the backend applies, done here first so an obviously
 * wrong file is rejected without a 10 MB round trip.
 */
export function isSupportedDocument(file: Pick<File, 'name'>): boolean {
  const lower = file.name.toLowerCase();
  return DOCUMENT_EXTENSIONS.some(ext => lower.endsWith(ext));
}

/** Why a file cannot be uploaded, or null when it can. */
export function documentRejectionReason(file: Pick<File, 'name' | 'size'>): string | null {
  if (file.size > MAX_DOCUMENT_BYTES) {
    return `${file.name} is ${formatBytes(file.size)} — the limit is 10 MB.`;
  }
  if (file.size === 0) return `${file.name} is empty.`;
  if (!isSupportedDocument(file)) return `${file.name} is not a supported file type.`;
  return null;
}

/**
 * Documents the chat can actually answer from: ingested and embedded. A
 * `processing` file has no vectors yet, and a `failed` one never will.
 */
export function usableDocuments(docs: ChatDocument[]): ChatDocument[] {
  return docs.filter(doc => doc.status === 'ready' && doc.chunkCount > 0);
}

/** Total searchable chunks across usable documents — the RAG surface size. */
export function totalChunks(docs: ChatDocument[]): number {
  return usableDocuments(docs).reduce((sum, doc) => sum + doc.chunkCount, 0);
}

/**
 * How prominently to advertise RAG for a given state.
 *   • none      — nothing usable; do not claim the feature is on
 *   • ready     — at least one searchable document
 */
export type RagCoverage = 'none' | 'ready';

export function ragCoverage(docs: ChatDocument[]): RagCoverage {
  return usableDocuments(docs).length > 0 ? 'ready' : 'none';
}
