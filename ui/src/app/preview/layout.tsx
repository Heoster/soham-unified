import type { ReactNode } from 'react';

/**
 * The preview shell.
 *
 * Deliberately thin: the root layout already provides the theme provider,
 * toasts and the health probe, and anything more here would start to look like
 * a second application. This exists so the preview can own its own metadata
 * (noindex) and a full-height canvas for the chat route.
 */
export default function PreviewLayout({ children }: { children: ReactNode }) {
  return <div className="min-h-[100dvh] bg-background text-foreground">{children}</div>;
}
