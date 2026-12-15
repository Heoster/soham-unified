'use client';

/**
 * ChatUserMessage — what the user's own message shows in the chat.
 *
 * A message is not only text any more: "what's the time?" gets a clock widget
 * under it, "make a 5 minute timer" a timer, "create an HTML page" a build
 * chip while SOHAM writes the file. This component renders the text bubble
 * plus those attached pieces, and — the other half of the request — lets the
 * user attach a picture from the input bar and see it in the chat.
 *
 * Attached pictures are shown from a blob URL created from the File, so the
 * chat does not need a server upload just to display what you sent.
 */

import {useState} from 'react';
import {
  Clock,
  Timer as TimerIcon,
  Code2,
  Image as ImageIcon,
  BarChart3,
  PlayCircle,
  FileText,
  X,
} from 'lucide-react';
import {cn} from '@/lib/utils';
import {Avatar, AvatarFallback, AvatarImage} from '@/components/ui/avatar';
import {type Message, type MessageAttachment} from '@/lib/types';
import {useAuth} from '@/hooks/use-auth';
import {fromStoredIntent} from '@/lib/chat-widgets';

export interface ChatAttachment {
  /** Stable id for React keys and removal. */
  id: string;
  /** Display name, e.g. the original filename. */
  name: string;
  /** Object URL (created from the File) or a data URI. */
  previewUrl: string;
  /** MIME type, e.g. image/png. */
  type: string;
  sizeBytes?: number;
}

interface ChatUserMessageProps {
  message: Message;
  /** Pictures sent with this message (stored on it as data URLs). */
  attachments?: MessageAttachment[];
  onRemoveAttachment?: (attachment: ChatAttachment) => void;
  className?: string;
}

const CHIP_ICONS = {
  clock: Clock,
  timer: TimerIcon,
  code: Code2,
  image: ImageIcon,
  chart: BarChart3,
  video: PlayCircle,
} as const;

/**
 * Whether this chip holds something an `<img>` can display.
 *
 * A PDF travels with a `pdf:name` marker rather than a data URL — the bytes are
 * too large to persist with the chat — and a binary file travels with `file:`.
 * Rendering either one through `<img>` shows a broken-image icon in place of
 * the user's attachment, which reads as "your upload failed" when it did not.
 */
function isImageChip(attachment: ChatAttachment): boolean {
  return (
    attachment.type.startsWith('image/') && attachment.previewUrl.startsWith('data:image/')
  );
}

function AttachmentThumb({
  attachment,
  onRemove,
}: {
  attachment: ChatAttachment;
  onRemove?: (attachment: ChatAttachment) => void;
}) {
  const [open, setOpen] = useState(false);

  /*
   * A document gets a name-and-icon chip instead of a thumbnail.
   *
   * There is nothing to preview: the PDF's bytes were handed to the analyzer
   * and dropped, and the chat store keeps only the name. Showing the file as a
   * labelled card is honest about that, and it tells the user which document
   * this message was answered from.
   */
  if (!isImageChip(attachment)) {
    return (
      <div className="relative inline-flex max-w-[220px] items-center gap-2 rounded-xl border border-white/25 bg-black/10 px-2.5 py-2">
        <FileText className="h-4 w-4 shrink-0 opacity-80" aria-hidden="true" />
        <span className="min-w-0">
          <span className="block truncate text-[12px] font-medium leading-tight">
            {attachment.name}
          </span>
          {typeof attachment.sizeBytes === 'number' && attachment.sizeBytes > 0 && (
            <span className="block text-[10px] leading-tight opacity-70">
              {(attachment.sizeBytes / 1024).toFixed(0)} KB
            </span>
          )}
        </span>
        {onRemove && (
          <button
            type="button"
            onClick={() => onRemove(attachment)}
            className="ml-1 shrink-0 rounded-full p-0.5 opacity-70 hover:opacity-100"
            aria-label={`Remove attached file ${attachment.name}`}
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="relative inline-block">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="group/thumb block overflow-hidden rounded-xl border border-white/25 bg-black/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          aria-label={`Open attached image ${attachment.name}`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={attachment.previewUrl}
            alt={attachment.name}
            className="h-24 w-auto max-w-[180px] object-cover transition-transform duration-200 group-hover/thumb:scale-[1.03]"
            loading="lazy"
          />
        </button>
        {onRemove && (
          <button
            type="button"
            onClick={() => onRemove(attachment)}
            className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-background text-foreground shadow ring-1 ring-border transition-colors hover:bg-destructive hover:text-destructive-foreground"
            aria-label={`Remove attached image ${attachment.name}`}
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {open && (
        <div
          className="fixed inset-0 z-[70] flex flex-col bg-black/90 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Attached image preview"
          onClick={() => setOpen(false)}
        >
          <div className="flex items-center justify-between px-4 py-3" onClick={event => event.stopPropagation()}>
            <span className="truncate text-sm text-white/80">{attachment.name}</span>
            <button
              type="button"
              className="rounded-full bg-white/10 p-2 text-white hover:bg-white/20"
              onClick={() => setOpen(false)}
              aria-label="Close preview"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex flex-1 items-center justify-center overflow-hidden p-3" onClick={() => setOpen(false)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={attachment.previewUrl}
              alt={attachment.name}
              className="max-h-full max-w-full rounded-xl object-contain"
              onClick={event => event.stopPropagation()}
            />
          </div>
        </div>
      )}
    </>
  );
}

/**
 * The small chips under a user message: what SOHAM was asked to bring back.
 * They make the request visible — "you asked for the time", "you asked for a
 * 5 minute timer" — so the widget in the reply has an obvious origin.
 */
function WidgetChips({message}: {message: Message}) {
  const intent = fromStoredIntent(message.widgetIntent ?? null);
  const chips: Array<{icon: keyof typeof CHIP_ICONS; label: string}> = [];

  if (intent.clock) chips.push({icon: 'clock', label: 'Time · IST'});
  if (intent.timerSeconds !== null) {
    chips.push({
      icon: 'timer',
      label: intent.timerSeconds >= 60
        ? `${Math.round(intent.timerSeconds / 60)} min timer`
        : `${intent.timerSeconds} s timer`,
    });
  }
  if (intent.codeLanguage || intent.html) {
    chips.push({icon: 'code', label: intent.html ? 'HTML page' : `${(intent.codeLanguage ?? 'code').toUpperCase()} code`});
  }
  if (intent.chart) chips.push({icon: 'chart', label: 'Chart'});
  if (intent.video) chips.push({icon: 'video', label: 'Video'});

  if (chips.length === 0) return null;

  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {chips.map(chip => {
        const Icon = CHIP_ICONS[chip.icon];
        return (
          <span
            key={chip.label}
            className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-muted/60 px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
          >
            <Icon className="h-2.5 w-2.5" aria-hidden="true" />
            {chip.label}
          </span>
        );
      })}
    </div>
  );
}

export function ChatUserMessage({message, attachments = [], onRemoveAttachment, className}: ChatUserMessageProps) {
  const {user} = useAuth();
  const stored: MessageAttachment[] = attachments.length > 0 ? attachments : message.attachments ?? [];
  const attached: ChatAttachment[] = stored
    .map(attachment => ({
        id: attachment.id,
        name: attachment.name,
        type: attachment.type,
        previewUrl: attachment.dataUrl,
        sizeBytes: attachment.sizeBytes,
      }));
  /*
   * The row used to be gated on the first attachment having a *preview URL*,
   * which a document never has — so a message carrying only a PDF rendered no
   * chips at all, and the file the answer was built from was invisible in the
   * transcript. Gate on there being attachments instead; `AttachmentThumb`
   * decides how to draw each one.
   */
  const hasAttachments = attached.length > 0;

  return (
    <div className={cn('group flex w-full max-w-full items-start gap-3 overflow-hidden md:gap-4 flex-row-reverse', className)}>
      <Avatar className="h-8 w-8 shrink-0 bg-accent ring-2 ring-accent/20 ring-offset-2 ring-offset-background md:h-10 md:w-10">
        <AvatarImage src={user?.photoURL ?? ''} alt={user?.displayName ?? 'You'} />
        <AvatarFallback className="bg-accent font-semibold text-accent-foreground">
          {user?.displayName ? user.displayName.charAt(0).toUpperCase() : 'U'}
        </AvatarFallback>
      </Avatar>

      {/* Same as the assistant side: fill the column instead of being capped
          twice. A user's line mirrors the reply so the two agree on the edge. */}
      <div className="flex min-w-0 w-full flex-col items-end gap-2">
        <div className="w-full max-w-full overflow-hidden rounded-2xl rounded-tr-sm bg-primary px-3 py-3 text-primary-foreground shadow-sm md:px-4">
          {hasAttachments && (
            <div className="mb-2 flex flex-wrap gap-2">
              {attached.map(attachment => (
                <AttachmentThumb key={attachment.id} attachment={attachment} onRemove={onRemoveAttachment} />
              ))}
            </div>
          )}
          <p className="whitespace-pre-wrap break-words text-[0.97rem] leading-7 [overflow-wrap:anywhere] md:text-[1rem]">
            {message.content}
          </p>
        </div>
        <WidgetChips message={message} />
      </div>
    </div>
  );
}
