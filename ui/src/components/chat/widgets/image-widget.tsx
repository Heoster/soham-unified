'use client';

/**
 * ImageWidget — the picture half of a chat answer.
 *
 * Two kinds arrive here:
 *   • 'url' — an AI-generated image the backend returned for an image request
 *   • 'svg' — a diagram the reply drew inline
 *
 * Both get a lightbox, a Download button and an "open in new tab" link, so the
 * image is as usable inside the chat as the image card the message renderer
 * shows for markdown images.
 */

import {useEffect, useState} from 'react';
import {Download, Maximize2, X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';

interface ImageWidgetProps {
  kind: 'svg' | 'url';
  title?: string;
  src?: string;
  svg?: string;
  className?: string;
}

function downloadName(kind: 'svg' | 'url', src?: string): string {
  const extension = kind === 'svg' ? 'svg' : (src?.match(/\.(png|jpe?g|webp|gif|avif)(?:\?|$)/i)?.[1] ?? 'png');
  return `soham-image-${Date.now()}.${extension.toLowerCase()}`;
}

export function ImageWidget({kind, title = 'Image', src, svg, className}: ImageWidgetProps) {
  const [open, setOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [open]);

  const download = async () => {
    setDownloading(true);
    try {
      let blob: Blob;
      if (kind === 'svg' && svg) {
        blob = new Blob([svg], {type: 'image/svg+xml'});
      } else if (src) {
        const response = await fetch(src);
        blob = await response.blob();
      } else {
        return;
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = downloadName(kind, src);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch {
      if (src) window.open(src, '_blank', 'noopener,noreferrer');
    } finally {
      setDownloading(false);
    }
  };

  const openInNewTab = () => {
    const href = kind === 'svg' && svg
      ? URL.createObjectURL(new Blob([svg], {type: 'image/svg+xml'}))
      : src;
    if (href) window.open(href, '_blank', 'noopener,noreferrer');
  };

  return (
    <>
      <figure className={cn('image-widget not-prose my-3 overflow-hidden rounded-2xl border border-border/70 bg-card/70 shadow-sm', className)}>
        <div
          className="relative cursor-zoom-in overflow-hidden bg-muted/30"
          onClick={() => setOpen(true)}
          role="button"
          tabIndex={0}
          aria-label={`Open ${title} preview`}
          onKeyDown={event => (event.key === 'Enter' || event.key === ' ') && setOpen(true)}
        >
          {kind === 'svg' && svg ? (
            <div
              className="mx-auto flex max-h-[360px] w-full items-center justify-center p-3 [&>svg]:h-auto [&>svg]:max-h-[340px] [&>svg]:w-full"
              // The SVG is produced by extractSvg(), which rejects scripts and
              // event handlers before it ever reaches this component.
              dangerouslySetInnerHTML={{__html: svg}}
            />
          ) : src ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={src} alt={title} className="mx-auto max-h-[420px] w-full object-contain" loading="lazy" />
          ) : null}
          <span className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-1 text-[10px] font-medium text-white opacity-0 transition-opacity hover:opacity-100 sm:opacity-100">
            <Maximize2 className="h-3 w-3" aria-hidden="true" />
            Preview
          </span>
        </div>

        <figcaption className="flex items-center justify-between gap-2 border-t border-border/50 px-3 py-2">
          <span className="truncate text-[11px] text-muted-foreground">{title}</span>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 px-2 text-xs" onClick={download} disabled={downloading}>
              <Download className="h-3.5 w-3.5" />
              {downloading ? 'Saving…' : 'Download'}
            </Button>
          </div>
        </figcaption>
      </figure>

      {open && (
        <div
          className="fixed inset-0 z-[70] flex flex-col bg-black/90 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={`${title} preview`}
          onClick={() => setOpen(false)}
        >
          <div className="flex shrink-0 items-center justify-between px-4 py-3" onClick={event => event.stopPropagation()}>
            <span className="truncate text-sm font-medium text-white/80">{title}</span>
            <div className="flex items-center gap-2">
              <Button type="button" variant="secondary" size="sm" className="h-8 gap-1.5" onClick={openInNewTab}>
                Open
              </Button>
              <button
                type="button"
                className="rounded-full bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
                onClick={() => setOpen(false)}
                aria-label="Close preview"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          <div className="flex flex-1 items-center justify-center overflow-hidden px-3 pb-3" onClick={() => setOpen(false)}>
            {kind === 'svg' && svg ? (
              <div
                className="max-h-full w-full max-w-4xl overflow-auto rounded-xl bg-white p-4 [&>svg]:h-auto [&>svg]:w-full"
                onClick={event => event.stopPropagation()}
                dangerouslySetInnerHTML={{__html: svg}}
              />
            ) : src ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={src} alt={title} className="max-h-full max-w-full rounded-xl object-contain" onClick={event => event.stopPropagation()} />
            ) : null}
          </div>
        </div>
      )}
    </>
  );
}
