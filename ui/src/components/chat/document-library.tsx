'use client';

/**
 * DocumentLibrary — slide-in sheet showing the user's RAG document library.
 *
 * Features:
 *   • Upload a document (PDF, DOCX, TXT, MD, CSV, …) — progress bar while uploading
 *   • List of uploaded documents with name, size, chunk count, and status badge
 *   • Delete with inline confirm
 *   • "In context" notice: SOHAM automatically includes relevant chunks from
 *     ALL documents in every reply — nothing to toggle
 */

import { useRef, useState } from 'react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Separator } from '@/components/ui/separator';
import {
  FileText,
  Trash2,
  Upload,
  RefreshCw,
  BookOpen,
  AlertCircle,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
import { useDocuments } from '@/hooks/use-documents';
import {
  ACCEPTED_DOC_EXTENSIONS,
  isDocumentFile,
  docStatusLabel,
  docStatusColor,
  type DocumentRecord,
} from '@/lib/documents';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function StatusIcon({ status }: { status: DocumentRecord['status'] }) {
  if (status === 'ready')      return <CheckCircle2 className="h-3.5 w-3.5 text-green-500" />;
  if (status === 'processing') return <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-500" />;
  return <AlertCircle className="h-3.5 w-3.5 text-red-500" />;
}

interface DocumentLibraryProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: string | undefined;
}

export function DocumentLibrary({ open, onOpenChange, userId }: DocumentLibraryProps) {
  const { documents, loading, uploads, uploadFile, deleteDocument, refresh } =
    useDocuments(userId);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmId, setConfirmId]   = useState<string | null>(null);

  const handleFiles = (files: FileList | null) => {
    if (!files) return;
    const valid = Array.from(files).filter(isDocumentFile).slice(0, 5);
    if (valid.length === 0) return;
    for (const f of valid) uploadFile(f);
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    await deleteDocument(id);
    setDeletingId(null);
    setConfirmId(null);
  };

  const totalReady = documents.filter(d => d.status === 'ready').length;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        {/* Header */}
        <SheetHeader className="border-b px-5 py-4">
          <div className="flex items-center justify-between">
            <SheetTitle className="flex items-center gap-2 text-base">
              <BookOpen className="h-4 w-4" />
              Document Library
            </SheetTitle>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={refresh}
              disabled={loading}
              title="Refresh"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </Button>
          </div>
          <SheetDescription className="text-xs leading-snug">
            {totalReady > 0
              ? `${totalReady} document${totalReady > 1 ? 's' : ''} in context — SOHAM searches them automatically.`
              : 'Upload documents and SOHAM will cite them when answering questions.'}
          </SheetDescription>
        </SheetHeader>

        {/* Upload area */}
        <div className="border-b px-5 py-4">
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPTED_DOC_EXTENSIONS}
            multiple
            className="hidden"
            onChange={e => { handleFiles(e.target.files); e.target.value = ''; }}
          />

          {/* Drop zone */}
          <div
            className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border/70 bg-muted/40 p-6 text-center transition-colors hover:border-primary/50 hover:bg-primary/5"
            onClick={() => fileInputRef.current?.click()}
            onDragOver={e => e.preventDefault()}
            onDrop={e => {
              e.preventDefault();
              handleFiles(e.dataTransfer.files);
            }}
          >
            <Upload className="h-6 w-6 text-muted-foreground" />
            <div>
              <p className="text-sm font-medium">Drop a file or click to upload</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                PDF, DOCX, TXT, MD, CSV, JSON, XML — up to 10 MB each
              </p>
            </div>
          </div>

          {/* Active upload progress bars */}
          {uploads.length > 0 && (
            <ul className="mt-3 space-y-2">
              {uploads.map(u => (
                <li key={u.fileName} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="max-w-[200px] truncate font-medium">{u.fileName}</span>
                    <span className="text-muted-foreground">
                      {u.status === 'error' ? (
                        <span className="text-destructive">{u.error ?? 'Failed'}</span>
                      ) : u.status === 'done' ? (
                        'Done ✓'
                      ) : u.status === 'processing' ? (
                        'Processing…'
                      ) : (
                        `${u.pct}%`
                      )}
                    </span>
                  </div>
                  <Progress
                    value={u.pct}
                    className={`h-1.5 ${u.status === 'error' ? '[&>div]:bg-destructive' : ''}`}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Document list */}
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {loading && documents.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Loading…
            </div>
          ) : documents.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
              <FileText className="h-8 w-8 text-muted-foreground/50" />
              <p className="text-sm text-muted-foreground">No documents yet.</p>
              <p className="text-xs text-muted-foreground">
                Upload one above and SOHAM will cite it in answers.
              </p>
            </div>
          ) : (
            <ul className="space-y-2">
              {documents.map(doc => (
                <li
                  key={doc.id}
                  className="group flex items-start gap-3 rounded-xl border bg-card p-3 transition-colors hover:bg-muted/40"
                >
                  <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />

                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="truncate text-sm font-medium leading-tight" title={doc.name}>
                      {doc.name}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${docStatusColor(doc.status)}`}
                      >
                        <StatusIcon status={doc.status} />
                        {docStatusLabel(doc.status)}
                      </span>
                      <span className="text-[10px] text-muted-foreground">
                        {formatBytes(doc.sizeBytes)}
                      </span>
                      {doc.status === 'ready' && doc.chunkCount > 0 && (
                        <span className="text-[10px] text-muted-foreground">
                          {doc.chunkCount} chunk{doc.chunkCount !== 1 ? 's' : ''}
                        </span>
                      )}
                      {doc.truncated && (
                        <Badge variant="outline" className="h-4 px-1.5 py-0 text-[9px]">
                          truncated
                        </Badge>
                      )}
                    </div>
                    {doc.status === 'failed' && doc.error && (
                      <p className="text-[10px] text-destructive">{doc.error}</p>
                    )}
                  </div>

                  {/* Delete */}
                  {confirmId === doc.id ? (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        size="sm"
                        variant="destructive"
                        className="h-6 px-2 text-[10px]"
                        disabled={deletingId === doc.id}
                        onClick={() => handleDelete(doc.id)}
                      >
                        {deletingId === doc.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          'Delete'
                        )}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-[10px]"
                        onClick={() => setConfirmId(null)}
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
                      onClick={() => setConfirmId(doc.id)}
                      title="Delete document"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Footer */}
        {documents.length > 0 && (
          <>
            <Separator />
            <div className="px-5 py-3">
              <p className="text-xs text-muted-foreground">
                SOHAM searches all{' '}
                <span className="font-medium text-foreground">{totalReady}</span> ready document
                {totalReady !== 1 ? 's' : ''} on every message. No toggle needed.
              </p>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
