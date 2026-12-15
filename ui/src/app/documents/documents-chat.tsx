'use client';

/**
 * The documents workspace: your files on one side, the questions about them on
 * the other.
 *
 * ── What this page is for ─────────────────────────────────────────────────────
 *
 * Chatting with your own files. Upload a PDF, a contract, a set of notes, and
 * ask it questions. The answer comes from those files, because the backend
 * searches them on every turn and puts the matching passages in front of the
 * model before it replies.
 *
 * ── Why it is not part of `/chat` ────────────────────────────────────────────
 *
 * Because the two jobs pull in opposite directions. Normal chat should answer
 * from the world: search, general knowledge, whatever the model knows. This page
 * should answer from your files, and a user reading an answer here wants to be
 * sure it came from their document rather than from the model's memory.
 *
 * Keeping them on one screen meant the sidebar said "Documents" and the composer
 * said nothing, so a user could not tell which of the two was happening. Now
 * each has a screen: `/chat` for questions, `/documents` for files.
 *
 * ── The empty state is the point ─────────────────────────────────────────────
 *
 * With no documents there is nothing this page can answer that `/chat` cannot,
 * so it does not pretend otherwise: it explains what to add, offers the picker
 * immediately, and links back to chat.
 */

import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  FileText,
  Loader2,
  RefreshCw,
  Send,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';

import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';
import {useToast} from '@/hooks/use-toast';
import {useAuth} from '@/hooks/use-auth';
import {useDocuments} from '@/hooks/use-documents';
import {
  DOCUMENT_ACCEPT,
  MAX_DOCUMENT_BYTES,
  formatBytes,
  ragCoverage,
  totalChunks,
  usableDocuments,
  type ChatDocument,
} from '@/lib/chat-documents';
import {streamDocumentAnswer} from '@/lib/documents-chat';
import type {Settings} from '@/lib/types';

/** The settings this page sends. Kept here so the page has no settings UI of its own. */
const PAGE_SETTINGS: Settings = {
  model: 'auto',
  tone: 'helpful',
  technicalLevel: 'intermediate',
} as Settings;

type Turn = {question: string; answer: string; failed?: boolean};

function StatusBadge({doc}: {doc: ChatDocument}) {
  if (doc.status === 'processing') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
        <Loader2 className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />
        Indexing
      </span>
    );
  }
  if (doc.status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-1.5 py-0.5 text-[10px] font-medium text-destructive">
        <AlertCircle className="h-2.5 w-2.5" aria-hidden="true" />
        Failed
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
      <CheckCircle2 className="h-2.5 w-2.5" aria-hidden="true" />
      Searchable
    </span>
  );
}

function DocumentRow({
  doc,
  deleting,
  onDelete,
}: {
  doc: ChatDocument;
  deleting: boolean;
  onDelete: (doc: ChatDocument) => void;
}) {
  return (
    <li className="flex items-start gap-2.5 rounded-lg border px-2.5 py-2">
      <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium leading-tight">{doc.name}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          <StatusBadge doc={doc} />
          <span>{formatBytes(doc.sizeBytes)}</span>
          {doc.status === 'ready' && doc.chunkCount > 0 && (
            <span>
              {doc.chunkCount} passage{doc.chunkCount === 1 ? '' : 's'}
            </span>
          )}
          {doc.truncated && (
            <span className="text-amber-600 dark:text-amber-500">truncated</span>
          )}
        </div>
        {doc.status === 'failed' && doc.error && (
          <p className="mt-1 text-[11px] leading-snug text-destructive">{doc.error}</p>
        )}
      </div>
      <Button
        variant="ghost"
        size="icon"
        className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
        onClick={() => onDelete(doc)}
        disabled={deleting}
        title={`Delete ${doc.name}`}
      >
        {deleting ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        <span className="sr-only">Delete {doc.name}</span>
      </Button>
    </li>
  );
}

export function DocumentsChat() {
  const {user} = useAuth();
  const {toast} = useToast();
  const state = useDocuments(user?.uid);
  const {documents, loading, uploading, deletingId, error, refresh, upload, remove} = state;

  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [isAnswering, setIsAnswering] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const usable = useMemo(() => usableDocuments(documents), [documents]);
  const coverage = ragCoverage(documents);
  const chunks = totalChunks(documents);
  const canAsk = usable.length > 0 && !isAnswering;

  // Abandon an in-flight answer when the page goes away, rather than letting a
  // stream keep writing into a component that no longer exists.
  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    endRef.current?.scrollIntoView({behavior: 'smooth', block: 'end'});
  }, [turns.length, isAnswering]);

  const handleFiles = useCallback(
    async (files: FileList | null) => {
      const file = files?.[0];
      if (!file) return;
      await upload(file);
      if (inputRef.current) inputRef.current.value = '';
    },
    [upload],
  );

  const ask = useCallback(async () => {
    const text = question.trim();
    if (!text || isAnswering) return;
    if (usable.length === 0) {
      toast({
        title: 'Add a document first',
        description: 'There is nothing to answer from yet.',
      });
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setQuestion('');
    setIsAnswering(true);
    setStatus(null);
    setTurns(previous => [...previous, {question: text, answer: ''}]);

    /*
     * History is the finished turns only, and only the last few. The backend
     * has no server-side history for this page and needs enough context to
     * resolve "and the second clause?" without dragging a long transcript into
     * every request.
     */
    const history = turns.slice(-6).flatMap(turn => [
      {role: 'user' as const, content: turn.question},
      {role: 'assistant' as const, content: turn.answer},
    ]);

    try {
      const result = await streamDocumentAnswer(text, {
        settings: PAGE_SETTINGS,
        history,
        signal: controller.signal,
        onToken: token =>
          setTurns(previous => {
            const next = [...previous];
            const last = next[next.length - 1];
            if (last) next[next.length - 1] = {...last, answer: last.answer + token};
            return next;
          }),
        onStatus: setStatus,
      });

      if (result.error) {
        setTurns(previous => {
          const next = [...previous];
          const last = next[next.length - 1];
          if (last && !last.answer.trim()) {
            /*
             * Nothing arrived, so the row would be an empty bubble. Replace the
             * question's answer with the explanation instead of printing the
             * backend's error beside a blank space.
             */
            next[next.length - 1] = {...last, answer: result.error ?? '', failed: true};
          } else if (last) {
            // A partial answer is still useful; the failure is appended.
            next[next.length - 1] = {
              ...last,
              answer: `${last.answer}\n\n_${result.error}_`,
            };
          }
          return next;
        });
      }
    } catch {
      setTurns(previous => {
        const next = [...previous];
        const last = next[next.length - 1];
        if (last) {
          next[next.length - 1] = {
            ...last,
            answer:
              last.answer ||
              'The answer stopped unexpectedly. Check your connection and try again.',
            failed: !last.answer,
          };
        }
        return next;
      });
    } finally {
      setIsAnswering(false);
      setStatus(null);
      abortRef.current = null;
      textareaRef.current?.focus();
    }
  }, [question, isAnswering, usable.length, turns, toast]);

  const stop = () => {
    abortRef.current?.abort();
    setIsAnswering(false);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void ask();
    }
  };

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-4rem)] w-full max-w-6xl flex-col gap-4 px-3 py-4 sm:px-5 sm:py-6">
      {/* ── Header ── */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link
            href="/chat"
            className="mb-1.5 inline-flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3 w-3" aria-hidden="true" />
            Back to chat
          </Link>
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">Chat with your documents</h1>
          <p className="mt-1 max-w-prose text-[13px] leading-relaxed text-muted-foreground">
            {coverage === 'ready'
              ? `Answers come from your ${usable.length} document${
                  usable.length === 1 ? '' : 's'
                } (${chunks} passage${chunks === 1 ? '' : 's'}).`
              : 'Add a PDF or notes file, then ask it anything. Answers are drawn from what you upload — never from the open web.'}
          </p>
        </div>
        <Button variant="outline" size="sm" asChild className="shrink-0">
          <Link href="/chat">Normal chat</Link>
        </Button>
      </header>

      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        {/* ── Library ── */}
        <aside className="flex min-h-0 flex-col rounded-xl border bg-card">
          <div className="flex items-center justify-between border-b px-3 py-2.5">
            <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Your library
            </p>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => void refresh()}
              disabled={loading}
              title="Refresh"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} aria-hidden="true" />
              <span className="sr-only">Refresh document list</span>
            </Button>
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
            <div
              onDragOver={event => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={event => {
                event.preventDefault();
                setDragging(false);
                void handleFiles(event.dataTransfer.files);
              }}
              className={cn(
                'rounded-xl border border-dashed px-3 py-5 text-center transition-colors',
                dragging ? 'border-primary bg-primary/5' : 'border-border',
              )}
            >
              <input
                ref={inputRef}
                type="file"
                accept={DOCUMENT_ACCEPT}
                className="sr-only"
                onChange={event => void handleFiles(event.target.files)}
                disabled={!user || Boolean(uploading)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => inputRef.current?.click()}
                disabled={!user || Boolean(uploading)}
              >
                {uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {uploading ? 'Uploading…' : 'Choose a file'}
              </Button>
              <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                PDF, DOCX, TXT, MD, CSV, JSON · up to {formatBytes(MAX_DOCUMENT_BYTES)}
              </p>
            </div>

            {uploading && (
              <div className="flex items-start gap-2 rounded-lg bg-muted/60 px-2.5 py-2 text-[12px]">
                <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{uploading.name}</p>
                  {uploading.error ? (
                    <p className="mt-0.5 leading-snug text-destructive">{uploading.error}</p>
                  ) : (
                    <p className="mt-0.5 text-muted-foreground">
                      Reading and indexing. Large PDFs can take a minute.
                    </p>
                  )}
                </div>
              </div>
            )}

            {error && (
              <div className="flex items-start gap-2 rounded-lg bg-destructive/10 px-2.5 py-2 text-[12px] text-destructive">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 leading-snug">{error}</span>
                <button
                  type="button"
                  onClick={() => void refresh()}
                  className="shrink-0 underline underline-offset-2"
                >
                  Retry
                </button>
              </div>
            )}

            {loading && documents.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                Loading…
              </div>
            ) : documents.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                No documents yet. Add a PDF or notes file to get started.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {documents.map(doc => (
                  <DocumentRow
                    key={doc.id}
                    doc={doc}
                    deleting={deletingId === doc.id}
                    onDelete={item => void remove(item.id)}
                  />
                ))}
              </ul>
            )}
          </div>

          <p className="shrink-0 border-t px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
            Your files are used only to answer your own questions. Deleting a document removes
            everything SOHAM learned from it.
          </p>
        </aside>

        {/* ── Conversation ── */}
        <section className="flex min-h-0 flex-col rounded-xl border bg-card">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-4 sm:px-4">
            {turns.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 px-4 py-10 text-center">
                <FileText className="h-8 w-8 text-muted-foreground/60" aria-hidden="true" />
                <div>
                  <p className="text-sm font-medium">
                    {usable.length > 0 ? 'Ask something about your files' : 'Add a file to begin'}
                  </p>
                  <p className="mx-auto mt-1 max-w-sm text-[12px] leading-relaxed text-muted-foreground">
                    {usable.length > 0
                      ? 'Answers are drawn from the documents in your library. Every claim should be traceable to one of them.'
                      : 'A PDF, a contract, your notes — once it is indexed, this page can answer from it.'}
                  </p>
                </div>
              </div>
            ) : (
              turns.map((turn, index) => (
                <div key={index} className="space-y-2">
                  <div className="flex justify-end">
                    <p className="w-full max-w-full whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm bg-primary px-3 py-2.5 text-[0.94rem] leading-7 text-primary-foreground [overflow-wrap:anywhere]">
                      {turn.question}
                    </p>
                  </div>
                  <div
                    className={cn(
                      'w-full whitespace-pre-wrap break-words rounded-2xl rounded-tl-sm border bg-muted/40 px-3 py-2.5 text-[0.94rem] leading-7 [overflow-wrap:anywhere]',
                      turn.failed && 'border-destructive/40 bg-destructive/5 text-destructive',
                    )}
                  >
                    {turn.answer || (
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        {status ?? 'Reading your documents…'}
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
            <div ref={endRef} />
          </div>

          {/* ── Composer ── */}
          <div className="shrink-0 border-t p-2.5 sm:p-3">
            <div className="flex items-end gap-2">
              <textarea
                ref={textareaRef}
                value={question}
                onChange={event => setQuestion(event.target.value)}
                onKeyDown={onKeyDown}
                rows={1}
                placeholder={
                  usable.length > 0
                    ? 'Ask about your documents…'
                    : 'Add a document to ask about it'
                }
                disabled={!user}
                className="max-h-40 min-h-[44px] flex-1 resize-none rounded-xl border bg-background px-3 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
              />
              {isAnswering ? (
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  className="h-11 w-11 shrink-0 rounded-xl"
                  onClick={stop}
                  title="Stop"
                >
                  <Square className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only">Stop answering</span>
                </Button>
              ) : (
                <Button
                  type="button"
                  size="icon"
                  className="h-11 w-11 shrink-0 rounded-xl"
                  onClick={() => void ask()}
                  disabled={!question.trim() || !canAsk}
                  title="Ask"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only">Ask</span>
                </Button>
              )}
            </div>
            <p className="mt-1.5 px-1 text-[11px] text-muted-foreground">
              {usable.length === 0
                ? 'Upload a document above to start'
                : `${usable.length} document${usable.length === 1 ? '' : 's'} searchable · Enter to send`}
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
