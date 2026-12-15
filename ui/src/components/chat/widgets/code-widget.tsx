'use client';

/**
 * CodeWidget — the "compiled" answer: code SOHAM wrote, ready to use.
 *
 * This is the widget that makes a code reply actionable:
 *   • an HTML answer runs straight away in a sandboxed iframe (no scripts can
 *     reach the app: allow-scripts only, never allow-same-origin)
 *   • any other language opens in its own code card with syntax highlighting
 *   • Copy, Download (the exact file, correct extension) and Open in new tab
 *
 * It is shown for the whole time the reply streams in, so the preview grows
 * as tokens arrive, the way a compile window fills up.
 */

import {useMemo, useState} from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  Maximize2,
  RefreshCw,
  X,
} from 'lucide-react';
import {Prism as SyntaxHighlighter} from 'react-syntax-highlighter';
import {oneDark} from 'react-syntax-highlighter/dist/cjs/styles/prism';
import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';
import {
  buildDownloadBlob,
  buildPreviewHtml,
  triggerBrowserDownload,
  type CodeFile,
} from '@/lib/chat-widgets';

interface CodeWidgetProps {
  file: CodeFile;
  /** The rest of the reply's code blocks (styles, scripts, helpers). */
  extraFiles?: CodeFile[];
  /** Reply is still streaming — the preview follows along. */
  isStreaming?: boolean;
  /** A code request — the header says "compiling" until the reply stops. */
  isBuilding?: boolean;
  className?: string;
}

const PREVIEWABLE = new Set(['html', 'css', 'javascript', 'svg']);

export function CodeWidget({
  file,
  extraFiles = [],
  isStreaming = false,
  isBuilding = false,
  className,
}: CodeWidgetProps) {
  const [copied, setCopied] = useState(false);
  const isHtml = file.language === 'html';
  // HTML opens on its preview; every other language opens on its source, so a
  // code answer is never hidden behind a toggle.
  const [showCode, setShowCode] = useState(() => !isHtml);
  const [showPreview, setShowPreview] = useState(isHtml);
  const [fullscreen, setFullscreen] = useState(false);
  const [previewKey, setPreviewKey] = useState(0);

  const allFiles = useMemo(() => [file, ...extraFiles], [file, extraFiles]);
  const canPreview = PREVIEWABLE.has(file.language) && (file.language !== 'css' || file.code.length > 0);
  const previewHtml = useMemo(
    () => (canPreview ? buildPreviewHtml(file, allFiles, {theme: 'light'}) : ''),
    [canPreview, file, allFiles]
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(file.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const download = () => {
    triggerBrowserDownload(buildDownloadBlob(file, allFiles), file.filename);
  };

  const openInNewTab = () => {
    const blob = new Blob([previewHtml || file.code], {
      type: canPreview ? 'text/html;charset=utf-8' : 'text/plain;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const languageLabel = (file.language || 'text').toUpperCase();
  const lineCount = file.code.split('\n').length;

  return (
    <>
      <div
        className={cn(
          'code-widget not-prose my-3 overflow-hidden rounded-2xl border border-border/70 bg-card/80 shadow-sm',
          className
        )}
      >
        {/* ── Header: what this is, and whether it is still compiling ── */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border/60 bg-muted/40 px-3 py-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-primary/10 text-primary" aria-hidden="true">
            <FileCode2 className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-foreground">{file.filename}</p>
            <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
              {languageLabel} · {lineCount} lines
              {extraFiles.length > 0 && ` · +${extraFiles.length} file${extraFiles.length > 1 ? 's' : ''}`}
            </p>
          </div>

          <span
            className={cn(
              'flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium',
              isStreaming
                ? 'border-primary/40 bg-primary/10 text-primary'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
            )}
            aria-live="polite"
          >
            <span className="relative flex h-1.5 w-1.5">
              {isStreaming && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />}
              <span className={cn('relative inline-flex h-1.5 w-1.5 rounded-full', isStreaming ? 'bg-primary' : 'bg-emerald-500')} />
            </span>
            {isStreaming ? (isBuilding ? 'Compiling…' : 'Writing…') : 'Ready'}
          </span>
        </div>

        {/* ── Toolbar ── */}
        <div className="flex flex-wrap items-center gap-1 border-b border-border/50 px-2 py-1.5">
          {canPreview && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5 px-2 text-xs"
              onClick={() => setShowPreview(value => !value)}
              aria-pressed={showPreview}
            >
              {showPreview ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {showPreview ? 'Hide preview' : 'Preview'}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 px-2 text-xs"
            onClick={() => setShowCode(value => !value)}
            aria-pressed={showCode}
          >
            <FileCode2 className="h-3.5 w-3.5" />
            {showCode ? 'Hide code' : 'Code'}
          </Button>
          <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 px-2 text-xs" onClick={copy}>
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 px-2 text-xs" onClick={download}>
            <Download className="h-3.5 w-3.5" />
            Download
          </Button>
          {canPreview && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="hidden h-7 gap-1.5 px-2 text-xs sm:inline-flex"
                onClick={() => setPreviewKey(key => key + 1)}
                title="Run the code again"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Rerun
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="hidden h-7 gap-1.5 px-2 text-xs sm:inline-flex"
                onClick={openInNewTab}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                New tab
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="ml-auto h-7 w-7 sm:hidden"
                onClick={() => setFullscreen(true)}
                title="Open full screen"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                <span className="sr-only">Open preview full screen</span>
              </Button>
            </>
          )}
        </div>

        {/* ── Preview (the "auto compile" result) ── */}
        {canPreview && showPreview && (
          <div className="relative border-b border-border/50 bg-white">
            <iframe
              key={previewKey}
              title={`Preview of ${file.filename}`}
              srcDoc={previewHtml}
              sandbox="allow-scripts allow-modals allow-forms allow-popups allow-pointer-lock allow-downloads"
              className="h-[320px] w-full sm:h-[380px]"
              loading="lazy"
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="absolute bottom-2 right-2 h-7 gap-1.5 bg-black/70 px-2 text-[11px] text-white hover:bg-black/80"
              onClick={() => setFullscreen(true)}
            >
              <Maximize2 className="h-3 w-3" />
              Expand
            </Button>
          </div>
        )}

        {/* ── Source ── */}
        {(showCode || !canPreview) && (
          <SyntaxHighlighter
            language={file.language || 'text'}
            style={oneDark}
            PreTag="div"
            className="soham-code-block !m-0 max-h-[420px] overflow-auto text-[13px]"
            customStyle={{margin: 0, background: 'transparent', maxWidth: '100%', overflowX: 'auto'}}
            showLineNumbers={lineCount > 6}
            lineNumberStyle={{opacity: 0.35, minWidth: '2.2em'}}
          >
            {file.code}
          </SyntaxHighlighter>
        )}
      </div>

      {/* ── Full-screen preview ── */}
      {fullscreen && (
        <div
          className="fixed inset-0 z-[70] flex flex-col bg-black/80 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={`${file.filename} preview`}
        >
          <div className="flex items-center justify-between gap-3 px-4 py-3 text-white">
            <p className="truncate text-sm font-medium">{file.filename}</p>
            <div className="flex items-center gap-2">
              <Button type="button" variant="secondary" size="sm" className="h-8 gap-1.5" onClick={openInNewTab}>
                <ExternalLink className="h-3.5 w-3.5" />
                New tab
              </Button>
              <button
                type="button"
                className="rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
                onClick={() => setFullscreen(false)}
                aria-label="Close preview"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-hidden bg-white">
            <iframe
              title={`Full preview of ${file.filename}`}
              srcDoc={previewHtml}
              sandbox="allow-scripts allow-modals allow-forms allow-popups allow-pointer-lock allow-downloads"
              className="h-full w-full"
            />
          </div>
        </div>
      )}
    </>
  );
}
