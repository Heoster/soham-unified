import type { Metadata } from 'next';
import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';

import { PreviewChat } from '@/components/preview/preview-chat';
import { ThemeToggle } from '@/components/theme-toggle';

export const metadata: Metadata = {
  title: 'Preview chat · SOHAM',
  robots: { index: false, follow: false },
};

/** Longest draft carried over from the landing composer. Mirrors the composer cap. */
const DRAFT_LIMIT = 8_000;

export default function PreviewChatPage({
  searchParams,
}: {
  searchParams?: { draft?: string | string[] };
}) {
  const raw = searchParams?.draft;
  const draft = typeof raw === 'string' ? raw.slice(0, DRAFT_LIMIT) : '';

  return (
    <div className="flex h-[100dvh] flex-col">
      <header className="flex items-center justify-between gap-2 border-b border-border/60 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            href="/preview"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition hover:bg-muted hover:text-foreground"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Preview
          </Link>
          <span className="h-4 w-px bg-border" aria-hidden="true" />
          <span className="truncate text-sm font-medium">Chat</span>
          <span className="shrink-0 rounded-full border border-border/80 px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
            live backend
          </span>
        </div>
        <ThemeToggle />
      </header>

      <PreviewChat initialDraft={draft} />
    </div>
  );
}
