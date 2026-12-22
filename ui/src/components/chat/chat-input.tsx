'use client';

/**
 * ChatInput — the message box.
 *
 * What lives here:
 *   • typing, Enter to send, Shift+Enter for a new line
 *   • the attachment button: an image can be attached to any message and is
 *     shown in the chat under the text (see chat-user-message.tsx)
 *   • paste and drag-and-drop of images straight onto the box
 *   • voice input (mic) and the record-audio modal
 *   • chips above the box announcing what SOHAM is about to build — "Clock",
 *     "HTML preview", "5 min timer" — so the widget in the reply is expected
 *   • Enter-to-send hint, and a Stop button in place of Send while a reply is
 *     streaming
 *
 * Layout note: this bar is the bottom row of the whole chat screen (header /
 * messages / input). It never scrolls away: the message list above it scrolls
 * and shrinks instead, so the box stays at the bottom of the screen at any
 * height.
 */

import {useForm, type SubmitHandler} from 'react-hook-form';
import {zodResolver} from '@hookform/resolvers/zod';
import {z} from 'zod';
import {describeAttachmentsForPrompt, isPdfFile, prepareFileAttachment} from '@/lib/chat-files';
import {Textarea} from '@/components/ui/textarea';
import {Button} from '@/components/ui/button';
import {
  Mic,
  ImagePlus,
  X,
  Paperclip,
  ArrowUp,
  Square,
  Clock,
  Code2,
  Timer as TimerIcon,
  BarChart3,
  Loader2,
  Sparkles,
  PlayCircle,
  FileText,
} from 'lucide-react';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormMessage,
} from '@/components/ui/form';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {cn} from '@/lib/utils';
import {ImageUpload} from './image-upload';
import {AudioRecorder} from './audio-recorder';
import {useToast} from '@/hooks/use-toast';
import {
  ACCEPTED_IMAGE_TYPES,
  fileToAttachment,
  fitAttachmentsToBudget,
  formatBytes,
  imageFilesFrom,
} from '@/lib/chat-attachments';
import {detectWidgetIntent, type WidgetIntent} from '@/lib/chat-widgets';
import {
  analyzePdf,
  describePdfsForPrompt,
  pdfRejectionReason,
  pdfQuestionFor,
  readPdfAsDataUri,
  type PendingPdf,
} from '@/lib/chat-pdf';
import {
  describeImagesForPrompt,
  isReadableImage,
  readImage,
  type ImageReading,
} from '@/lib/chat-vision';
import type {MessageAttachment} from '@/lib/types';
import { authedFetch } from '@/lib/client-authed-fetch';

const chatSchema = z.object({
  message: z.string(),
});

type ChatFormValues = z.infer<typeof chatSchema>;

interface ChatInputProps {
  onSendMessage: (message: string, attachments?: MessageAttachment[]) => void;
  /** Cancels the reply that is streaming right now. */
  onStop?: () => void;
  isLoading: boolean;
  userId?: string;
  /** Text to put in the message box for editing. Pass a new object each time. */
  draft?: {text: string; id: number} | null;
}

/** The chips shown above the box, describing what the draft will produce. */
function intentChips(intent: WidgetIntent): Array<{icon: typeof Clock; label: string; tone: 'primary' | 'muted'}> {
  const chips: Array<{icon: typeof Clock; label: string; tone: 'primary' | 'muted'}> = [];
  if (intent.timerSeconds !== null) {
    chips.push({
      icon: TimerIcon,
      label: intent.timerSeconds >= 60
        ? `${Math.round(intent.timerSeconds / 60)} min timer`
        : `${intent.timerSeconds} s timer`,
      tone: 'primary',
    });
  }
  if (intent.clock) chips.push({icon: Clock, label: `Clock · IST`, tone: 'primary'});
  if (intent.codeLanguage || intent.html) {
    chips.push({
      icon: Code2,
      label: intent.html ? 'HTML preview' : `${(intent.codeLanguage ?? 'code').toUpperCase()} code`,
      tone: 'primary',
    });
  }
  if (intent.chart) chips.push({icon: BarChart3, label: 'Chart', tone: 'muted'});
  if (intent.image) chips.push({icon: ImagePlus, label: 'Image', tone: 'muted'});
  if (intent.video) chips.push({icon: PlayCircle, label: 'Video', tone: 'primary'});
  return chips.slice(0, 4);
}

/**
 * A modal that is portalled to <body>.
 *
 * Why the portal matters: this dialog is rendered from inside the input bar,
 * whose wrapper uses `backdrop-blur`. A `backdrop-filter` makes the element a
 * containing block for `position: fixed` descendants, so a plain `fixed inset-0`
 * overlay resolved against that 60px-tall bar instead of the viewport — the
 * dimmed backdrop covered only the strip behind the message box and the sheet
 * was squeezed into it. Portalling out of the blurred subtree restores the
 * viewport as the containing block.
 */
function Modal({
  open,
  onClose,
  title,
  subtitle,
  labelledBy,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  labelledBy?: string;
  children: React.ReactNode;
}) {
  const [mounted, setMounted] = useState(false);

  // SSR-safe: document.body only exists in the browser.
  useEffect(() => setMounted(true), []);

  // Close on Escape, and keep the page behind from scrolling while open.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onClose]);

  if (!mounted || !open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={labelledBy ? undefined : title}
        aria-labelledby={labelledBy}
        className="flex max-h-[92dvh] w-full flex-col rounded-t-2xl border border-border bg-background shadow-2xl sm:max-w-lg sm:rounded-2xl"
        onClick={event => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b px-5 pb-3 pt-5">
          <div className="min-w-0">
            <h3 id={labelledBy} className="truncate text-base font-semibold">{title}</h3>
            {subtitle && <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 transition-colors hover:bg-muted"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5">{children}</div>
      </div>
    </div>,
    document.body
  );
}

export function ChatInput({onSendMessage, onStop, isLoading, userId = 'anonymous', draft}: ChatInputProps) {
  const {toast} = useToast();
  const form = useForm<ChatFormValues>({
    resolver: zodResolver(chatSchema),
    defaultValues: {message: ''},
  });

  const [isVoiceChatActive, setIsVoiceChatActive] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [showImageUpload, setShowImageUpload] = useState(false);
  const [showAudioRecorder, setShowAudioRecorder] = useState(false);
  const [isAnalyzingImage, setIsAnalyzingImage] = useState(false);
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  /**
   * Text read out of non-image attachments, waiting to be folded into the
   * outgoing message. Kept beside `attachments` rather than on it because the
   * chat store only persists `MessageAttachment` fields, and a 32,000-character
   * string per file in IndexedDB would blow the per-message budget that keeps a
   * long chat loadable.
   */
  const [attachedText, setAttachedText] = useState<
    Array<{name: string; text: string; truncated: boolean}>
  >([]);
  /**
   * PDFs waiting to travel with this message.
   *
   * Kept off `attachments` because a `MessageAttachment` is persisted with the
   * chat and a 5 MB base64 string per document would blow the IndexedDB budget
   * that keeps an old chat loadable. The chip is the attachment; the bytes live
   * here for the one request that needs them and are dropped when the message
   * is sent.
   */
  const [pendingPdfs, setPendingPdfs] = useState<PendingPdf[]>([]);
  /**
   * True while an attached document or image is being read by a model.
   *
   * The send is held for the duration: the message cannot leave until its
   * attachments have been turned into text, or the model would answer a
   * question about a file it never saw.
   */
  const [isReadingAttachments, setIsReadingAttachments] = useState(false);
  const [isDropping, setIsDropping] = useState(false);
  const [isPreparingImage, setIsPreparingImage] = useState(false);
  const recognitionRef = useRef<{start: () => void; abort: () => void} | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const dropDepthRef = useRef(0);

  // ⌘K / Ctrl+K focuses the composer from anywhere on the chat screen (B.12).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      textareaRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const value = form.watch('message');
  const intent = useMemo(() => detectWidgetIntent(value ?? ''), [value]);
  const chips = useMemo(() => intentChips(intent), [intent]);

  // Fill the box with a suggestion and put the cursor at the end.
  useEffect(() => {
    if (!draft) return;
    form.setValue('message', draft.text, {shouldDirty: true, shouldValidate: true});
    requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (!element) return;
      element.focus();
      element.setSelectionRange(element.value.length, element.value.length);
    });
  }, [draft, form]);

  // Grow the textarea with the draft (max height is set in CSS).
  const resizeTextarea = useCallback(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 176)}px`;
  }, []);

  useEffect(() => {
    resizeTextarea();
  }, [value, resizeTextarea]);

  const playSound = () => {
    if (typeof window !== 'undefined' && !audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext ||
        (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext!)();
    }
    if (!audioContextRef.current) return;
    const context = audioContextRef.current;
    const oscillator = context.createOscillator();
    const gainNode = context.createGain();
    oscillator.connect(gainNode);
    gainNode.connect(context.destination);
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(880, context.currentTime);
    gainNode.gain.setValueAtTime(0.08, context.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.2);
    oscillator.start(context.currentTime);
    oscillator.stop(context.currentTime + 0.2);
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const SpeechRecognition =
      (window as unknown as {webkitSpeechRecognition?: new () => unknown}).webkitSpeechRecognition ??
      (window as unknown as {SpeechRecognition?: new () => unknown}).SpeechRecognition;
    if (!SpeechRecognition) return;

    const recognition: any = new (SpeechRecognition as any)();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = 'en-US';

    recognition.onstart = () => {
      playSound();
      setIsListening(true);
    };
    recognition.onresult = (event: any) => {
      const transcript = event.results[0][0].transcript;
      if (transcript) onSendMessage(transcript);
    };
    recognition.onerror = (event: any) => {
      if (event.error !== 'no-speech' && event.error !== 'aborted') {
        console.error('Speech recognition error:', event.error);
      }
      setIsListening(false);
    };
    recognition.onend = () => setIsListening(false);

    recognitionRef.current = recognition as {start: () => void; abort: () => void};
    return () => {
      recognitionRef.current?.abort();
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        void audioContextRef.current.close();
      }
    };
  }, [onSendMessage]);

  useEffect(() => {
    if (isVoiceChatActive && !isLoading && !isListening) {
      try {
        recognitionRef.current?.start();
      } catch (error) {
        if (error instanceof Error && !error.message.includes('already')) {
          console.error('Speech recognition error:', error);
        }
      }
    } else if (!isVoiceChatActive || isLoading) {
      try {
        recognitionRef.current?.abort();
      } catch {
        // ignore abort errors
      }
    }
  }, [isVoiceChatActive, isLoading, isListening]);

  const addFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setIsPreparingImage(true);
      try {
        const prepared: MessageAttachment[] = [];
        const readable: Array<{name: string; text: string; truncated: boolean}> = [];
        const problems: string[] = [];
        const pdfs: PendingPdf[] = [];
        /** PDFs whose bytes we could not read — attached as a name only. */
        const failedPdfs: MessageAttachment[] = [];

        for (const file of files.slice(0, 4 - attachments.length)) {
          /*
           * A PDF is read for its bytes, not its text.
           *
           * `prepareFileAttachment` returns an empty `text` for one, which is
           * why an attached PDF used to contribute nothing to the prompt. Here
           * the file is kept as the data URI the analyzer route takes, and the
           * reading happens on send, when there is a real question to ask it.
           * An unreadable PDF is still attached, with the reason, rather than
           * vanishing from the picker.
           */
          if (isPdfFile(file)) {
            const rejection = pdfRejectionReason(file);
            if (rejection) {
              problems.push(`${file.name}: ${rejection}`);
              continue;
            }

            try {
              const dataUri = await readPdfAsDataUri(file);
              const id = `pdf_${Date.now().toString(36)}_${Math.random()
                .toString(36)
                .slice(2, 8)}`;
              pdfs.push({
                id,
                name: file.name || 'document.pdf',
                dataUri,
                sizeBytes: file.size,
              });
              prepared.push({
                id,
                name: file.name || 'document.pdf',
                type: 'application/pdf',
                // `pdf:` marks it for the chip renderer and keeps the chat
                // store from treating it as a broken image.
                dataUrl: `pdf:${encodeURIComponent(file.name || 'document.pdf')}`,
                sizeBytes: file.size,
              });
            } catch (error) {
              failedPdfs.push({
                id: `pdf_${Date.now().toString(36)}`,
                name: file.name || 'document.pdf',
                type: 'application/pdf',
                dataUrl: `file:${encodeURIComponent(file.name || 'document.pdf')}`,
                sizeBytes: file.size,
              });
              problems.push(
                `${file.name}: ${
                  error instanceof Error ? error.message : 'could not be read'
                }`,
              );
            }
            continue;
          }

          /*
           * Images go through the existing shrink-and-encode path; anything else
           * is read as text where possible. A file that cannot be read is still
           * attached, with a note explaining what the model will and will not
           * see — better than the old behaviour, which was to filter it out
           * before the user found out.
           */
          const result = await prepareFileAttachment(file, fileToAttachment);
          prepared.push(result.attachment);
          if (result.text) {
            readable.push({name: file.name, text: result.text, truncated: result.truncated});
          }
          if (result.note) problems.push(`${file.name}: ${result.note}`);
        }

        // Keep the whole message inside the storage budget, so a chat full of
        // pictures still saves and reloads.
        const fitted = await fitAttachmentsToBudget(prepared.filter(a => a.type.startsWith('image/')));
        const nonImages = prepared.filter(a => !a.type.startsWith('image/'));

        setAttachedText(previous => [...previous, ...readable]);
        setPendingPdfs(previous => [...previous, ...pdfs]);
        setAttachments(previous => [...previous, ...fitted, ...nonImages, ...failedPdfs].slice(0, 4));

        if (problems.length > 0) {
          toast({
            title: problems.length === 1 ? 'Attached, with a limit' : 'Attached, with limits',
            description: problems.join(' '),
          });
        }
      } catch (error) {
        toast({
          title: 'Could not attach the file',
          description: error instanceof Error ? error.message : 'Please try another file',
          variant: 'destructive',
        });
      } finally {
        setIsPreparingImage(false);
      }
    },
    [attachments.length, toast]
  );

  const removeAttachment = (id: string) => {
    setAttachments(previous => previous.filter(attachment => attachment.id !== id));
    // The chip and the bytes share an id: removing the chip must drop the PDF
    // too, or the next message would carry a document the user just removed.
    setPendingPdfs(previous => previous.filter(pdf => pdf.id !== id));
  };

  const analyzeUploadedImage = async (payload: {
    url: string;
    path: string;
    imageDataUri: string;
    contentType?: string;
    analysisType?: string;
  }) => {
    setIsAnalyzingImage(true);

    const typeMap: Record<string, {problemType: string; prefix: string}> = {
      math: {problemType: 'math', prefix: 'Solve the math problem in this image step by step.'},
      ocr: {problemType: 'ocr', prefix: 'Extract and transcribe all text visible in this image.'},
      document: {problemType: 'document', prefix: 'Analyze and summarize this document or screenshot.'},
      creative: {problemType: 'creative', prefix: 'Describe this image creatively and suggest ideas inspired by it.'},
      general: {problemType: 'general', prefix: 'Analyze and describe what you see in this image.'},
    };
    const {problemType, prefix} = typeMap[payload.analysisType ?? 'general'] ?? typeMap.general;

    try {
      const response = await authedFetch('/api/ai/image-solver', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          imageDataUri: payload.imageDataUri,
          problemType,
          preferredModel: 'gemini-2.5-flash',
        }),
      });

      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error || 'Image analysis failed');
      if (!data.isSolvable && data.recognizedContent === 'Unable to process image') {
        throw new Error(data.solution || 'Image analysis failed');
      }

      onSendMessage(
        [
          `${prefix}`,
          `Image URL: ${payload.url}`,
          `Recognized content: ${data.recognizedContent}`,
          `Analysis: ${data.solution}`,
          'Use this image context for my follow-up questions.',
        ].join('\n\n')
      );
    } catch (error) {
      toast({
        title: 'Image analysis failed',
        description: error instanceof Error ? error.message : 'Please try again',
        variant: 'destructive',
      });
    } finally {
      setIsAnalyzingImage(false);
      setShowImageUpload(false);
    }
  };

  /**
   * Read the attachments, then send once with their readings in the prompt.
   *
   * This is the fix for both attachment complaints, and they share a cause.
   *
   * The chat backend reads `message` and `settings` from the request and drops
   * everything else — an attached image and an attached PDF both arrived as
   * nothing at all. The picture still *looked* attached because the thumbnail
   * is drawn from a data URL in the browser, and a PDF still looked attached
   * because the chip carries its name. The model, meanwhile, was answering from
   * the filename.
   *
   * Both readers already exist in this app: `/api/ai/image-solver` for pictures
   * and `/api/ai/pdf-analyzer` for documents. Both return text. So each
   * attachment is read once here, and the readings are folded in above the
   * user's question — the same layout `describeAttachmentsForPrompt` already
   * uses for a .csv, which keeps one shape for "something the user attached".
   *
   * `userText` is what they typed: it becomes the question put to each
   * attachment, so "what is the notice period?" is answered rather than
   * summarised. With no text, each reader falls back to its default question.
   *
   * A file that cannot be read is reported and skipped; the message still goes,
   * because swallowing the user's question over an unreadable attachment is
   * worse than answering it with the rest.
   */
  const sendWithAttachmentReadings = async (body: string, userText: string) => {
    const outgoing = attachments;
    const pdfs = pendingPdfs;
    const images = outgoing.filter(isReadableImage);

    // Nothing to read: send synchronously, exactly as before.
    if (pdfs.length === 0 && images.length === 0) {
      onSendMessage(body, outgoing.length > 0 ? outgoing : undefined);
      setAttachments([]);
      setAttachedText([]);
      setPendingPdfs([]);
      return;
    }

    setIsReadingAttachments(true);
    const blocks: string[] = [];
    const failures: string[] = [];

    try {
      /*
       * Images first, and in parallel: a vision call is a few seconds and the
       * user is watching a locked composer. Documents are sequential on
       * purpose — each one is a full parse on the server, and firing four at
       * once is how a shared rate limit takes them all down.
       */
      if (images.length > 0) {
        const question = userText.trim() || undefined;
        const results = await Promise.all(
          images.map(image => readImage(image, question)),
        );

        const readings: ImageReading[] = [];
        results.forEach((result, index) => {
          if ('error' in result) {
            failures.push(`${images[index].name}: ${result.error}`);
          } else {
            readings.push(result);
          }
        });

        const block = describeImagesForPrompt(readings);
        if (block) blocks.push(block);
      }

      if (pdfs.length > 0) {
        const question = pdfQuestionFor(userText);
        for (const pdf of pdfs) {
          const result = await analyzePdf(pdf, question);
          if ('answer' in result) {
            blocks.push(describePdfsForPrompt([{name: pdf.name, answer: result.answer}]));
          } else {
            failures.push(`${pdf.name}: ${result.error}`);
          }
        }
      }
    } finally {
      setIsReadingAttachments(false);
    }

    const prefix = blocks.filter(Boolean).join('\n\n');
    const message = prefix ? `${prefix}\n\n${body}` : body;

    if (failures.length > 0) {
      toast({
        title:
          failures.length === 1
            ? 'One attachment was not read'
            : 'Some attachments were not read',
        description: failures.join(' '),
        variant: 'destructive',
      });
    }

    onSendMessage(message, outgoing.length > 0 ? outgoing : undefined);
    setAttachments([]);
    setAttachedText([]);
    setPendingPdfs([]);
  };

  const onSubmit: SubmitHandler<ChatFormValues> = data => {
    const text = data.message.trim();
    if (!text && attachments.length === 0) return;

    /*
     * Fold any extracted file text into the message itself.
     *
     * The backend receives the message plus attachment *metadata* — it never
     * sees file bytes, by design, so multi-megabyte files stay in the browser.
     * That means the only way a model can read an attached .csv or .ts is if the
     * text travels in the prompt, which is what this does. The block goes first
     * so the user's actual question follows it and stays the last thing read.
     */
    const fileBlock = describeAttachmentsForPrompt(attachedText);
    const body = fileBlock ? `${fileBlock}

${text}` : text;

    const hasOnlyImages = attachments.length > 0 && attachments.every(a => a.type.startsWith('image/'));
    const fallback = hasOnlyImages ? 'What is in this image?' : 'Summarise the attached file.';

    /*
     * Attachments need a round trip before the message can go.
     *
     * The chat backend reads `message` and `settings` and drops everything
     * else, so an attached image or PDF reaches the model as text or not at
     * all. This reads every attachment on send — when there is finally a real
     * question to ask it — then sends once with the readings folded in above
     * the user's text. The composer stays locked for the duration, so a second
     * send cannot race the first one's attachment state.
     */
    void sendWithAttachmentReadings(body || fallback, text);
    form.reset();
    requestAnimationFrame(resizeTextarea);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void form.handleSubmit(onSubmit)();
    }
  };

  // ── Paste an image ────
  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = imageFilesFrom(event.clipboardData);
    if (files.length > 0) {
      event.preventDefault();
      void addFiles(files);
    }
  };

  // ── Drag and drop an image ────
  const handleDragEnter = (event: React.DragEvent) => {
    if (!Array.from(event.dataTransfer?.items ?? []).some(item => item.kind === 'file')) return;
    event.preventDefault();
    dropDepthRef.current += 1;
    setIsDropping(true);
  };
  const handleDragLeave = (event: React.DragEvent) => {
    event.preventDefault();
    dropDepthRef.current = Math.max(0, dropDepthRef.current - 1);
    if (dropDepthRef.current === 0) setIsDropping(false);
  };
  const handleDrop = (event: React.DragEvent) => {
    event.preventDefault();
    dropDepthRef.current = 0;
    setIsDropping(false);
    void addFiles(imageFilesFrom(event.dataTransfer));
  };

  const canSend = (value ?? '').trim().length > 0 || attachments.length > 0;
  const busy =
    isLoading || isVoiceChatActive || isAnalyzingImage || isPreparingImage || isReadingAttachments;

  return (
    <>
      {/* ── Choose an image for AI analysis (modal) ── */}
      <Modal
        open={showImageUpload}
        onClose={() => setShowImageUpload(false)}
        title="Analyze Image"
        subtitle="Upload an image for AI analysis"
      >
        <ImageUpload
          userId={userId}
          onImageUploaded={analyzeUploadedImage}
          onCancel={() => setShowImageUpload(false)}
        />
      </Modal>

      {/* ── Record audio (modal) ── */}
      <Modal
        open={showAudioRecorder}
        onClose={() => setShowAudioRecorder(false)}
        title="Record Audio"
      >
        <AudioRecorder
          onTranscribed={text => {
            onSendMessage(text);
            setShowAudioRecorder(false);
          }}
          onCancel={() => setShowAudioRecorder(false)}
        />
      </Modal>

      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="w-full">
          {/* ── What the draft will produce (chips) ── */}
          {(chips.length > 0 || attachments.length > 0) && (
            <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1">
              {chips.map(chip => (
                <span
                  key={chip.label}
                  className={cn(
                    'build-chip inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.08em]',
                    chip.tone === 'primary'
                      ? 'border-primary/30 bg-primary/10 text-primary'
                      : 'border-border/70 bg-muted/60 text-muted-foreground'
                  )}
                  title="SOHAM will add this widget to the reply"
                >
                  <chip.icon className="h-2.5 w-2.5" aria-hidden="true" />
                  {chip.label}
                </span>
              ))}
              {intent.build && (
                <span className="build-chip inline-flex items-center gap-1 text-[10px] font-medium text-muted-foreground">
                  <Sparkles className="h-2.5 w-2.5 text-primary" aria-hidden="true" />
                  SOHAM will build and preview it
                </span>
              )}
            </div>
          )}

          <FormField
            control={form.control}
            name="message"
            render={({field}) => (
              <FormItem className="flex-1">
                <FormControl>
                  <div
                    className={cn(
                      'relative rounded-3xl border bg-background shadow-sm transition-colors focus-within:border-primary/50 focus-within:shadow-md',
                      isDropping && 'border-primary border-dashed bg-primary/5',
                      isVoiceChatActive && 'border-destructive'
                    )}
                    onDragEnter={handleDragEnter}
                    onDragOver={event => event.preventDefault()}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                  >
                    {/* Attachment previews sit inside the box, above the text */}
                    {attachments.length > 0 && (
                      <div className="flex flex-wrap gap-2 border-b border-border/60 px-3 pb-2 pt-3">
                        {attachments.map(attachment => (
                          <div
                            key={attachment.id}
                            className="group/att relative overflow-hidden rounded-xl border border-border/70 bg-muted"
                          >
                            {/*
                              * Images render as thumbnails; anything else gets a
                              * file tile. Pointing an <img> at a `file:`/`text:`
                              * marker renders a broken-image icon, which looks
                              * like a failed upload rather than an attached file.
                              */}
                            {attachment.dataUrl.startsWith('data:image/') ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={attachment.dataUrl}
                                alt={attachment.name}
                                className="h-16 w-16 object-cover"
                              />
                            ) : (
                              <div className="flex h-16 w-16 flex-col items-center justify-center gap-1 bg-muted px-1 text-center">
                                <FileText className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                                <span className="w-full truncate text-[9px] font-medium uppercase text-muted-foreground">
                                  {attachment.name.split('.').pop()?.slice(0, 5) ?? 'file'}
                                </span>
                              </div>
                            )}
                            <button
                              type="button"
                              onClick={() => removeAttachment(attachment.id)}
                              className="absolute right-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-white opacity-100 transition-opacity hover:bg-destructive sm:opacity-0 sm:group-hover/att:opacity-100"
                              aria-label={`Remove ${attachment.name}`}
                            >
                              <X className="h-3 w-3" />
                            </button>
                            <span className="absolute inset-x-0 bottom-0 truncate bg-black/50 px-1 py-0.5 text-[9px] text-white">
                              {formatBytes(attachment.sizeBytes)}
                            </span>
                          </div>
                        ))}
                        {isPreparingImage && (
                          <div className="flex h-16 w-16 items-center justify-center rounded-xl border border-dashed border-border bg-muted/60">
                            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                          </div>
                        )}
                      </div>
                    )}

                    {isDropping && (
                      <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-3xl bg-background/70 text-sm font-medium text-primary">
                        <ImagePlus className="mr-2 h-4 w-4" />
                        Drop the image to attach it
                      </div>
                    )}

                    <Textarea
                      placeholder={
                        isVoiceChatActive
                          ? 'Voice chat is active — speak now…'
                          : isAnalyzingImage
                            ? 'Analyzing your image…'
                            : 'Ask SOHAM anything — the time, a timer, code, a picture…'
                      }
                      rows={1}
                      className={cn(
                        /*
                         * `min-h-[44px]` on phones, 52px from `sm` up.
                         *
                         * 52px was picked for a desktop pointer; on a phone it
                         * is a mostly-empty box before anything is typed, and
                         * the composer is the one piece of chrome that is
                         * always on screen. 44px still clears the touch-target
                         * minimum and removes 8px permanently.
                         */
                        'min-h-[44px] max-h-44 resize-none border-0 bg-transparent py-3 pl-4 pr-4 text-sm shadow-none focus-visible:ring-0 sm:min-h-[52px] sm:py-3.5 md:text-base',
                        'transition-all duration-200'
                      )}
                      onKeyDown={handleKeyDown}
                      onPaste={handlePaste}
                      disabled={isLoading || isVoiceChatActive || isAnalyzingImage}
                      {...field}
                      ref={element => {
                        field.ref(element);
                        textareaRef.current = element;
                      }}
                    />

                    {/* ── Toolbar ── */}
                    {/*
                      * `pb-1.5 pt-1` on phones, more from `sm` up.
                      *
                      * `flex-wrap` was here for the old 44px buttons. With the
                      * row down to 36px the four actions and the send button fit
                      * a 320px screen without wrapping, so wrapping only made
                      * the bar two rows tall on the narrowest phones — the exact
                      * thing that ate the screen. `min-w-0` lets the right group
                      * shrink instead.
                      */}
                    <div className="flex min-w-0 items-center justify-between gap-1.5 px-1.5 pb-1.5 pt-1 sm:gap-2 sm:px-2 sm:pb-2 sm:pt-1.5">
                      <div className="flex items-center gap-0.5">
                        {/* Attach an image to this message */}
                        <input
                          ref={fileInputRef}
                          type="file"
                          /*
                           * No `accept` filter: hiding a file type in the picker
                           * was how a `.csv` used to vanish with no explanation.
                           * Every file is now attachable; what can be *read* is a
                           * separate question, and the answer is shown as a note
                           * on the attachment rather than as a silent rejection.
                           */
                          multiple
                          className="hidden"
                          onChange={event => {
                            void addFiles(Array.from(event.target.files ?? []));
                            event.target.value = '';
                          }}
                        />
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-9 w-9 rounded-xl touch-manipulation sm:h-9 sm:w-9"
                          disabled={busy}
                          onClick={() => fileInputRef.current?.click()}
                          title="Attach a file"
                        >
                          <Paperclip className="h-4 w-4" />
                          <span className="sr-only">Attach a file</span>
                        </Button>

                        {/*
                          * A dedicated PDF button, not just "the paperclip
                          * accepts .pdf too".
                          *
                          * The paperclip opens the OS picker unfiltered — that
                          * was a deliberate decision so no file type could
                          * silently vanish from it — but a picker showing every
                          * file on the phone gives a PDF no more prominence than
                          * a screenshot or a zip. The report was "pdf attach is
                          * not in the chat input bar", and the bar should say
                          * so. This button filters to PDFs and attaches them
                          * through the same path.
                          */}
                        <input
                          ref={pdfInputRef}
                          type="file"
                          accept="application/pdf,.pdf"
                          multiple
                          className="hidden"
                          onChange={event => {
                            void addFiles(Array.from(event.target.files ?? []));
                            event.target.value = '';
                          }}
                        />
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-9 w-9 rounded-xl touch-manipulation sm:h-9 sm:w-9"
                          disabled={busy}
                          onClick={() => pdfInputRef.current?.click()}
                          title="Attach a PDF"
                        >
                          <FileText className="h-4 w-4" />
                          <span className="sr-only">Attach a PDF</span>
                        </Button>

                        {/* Analyze an image with a chosen task (math, OCR…) */}
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className={cn('h-9 w-9 rounded-xl touch-manipulation sm:h-9 sm:w-9', isAnalyzingImage && 'animate-pulse text-primary')}
                          disabled={busy}
                          onClick={() => setShowImageUpload(true)}
                          title="Analyze image with AI"
                        >
                          <ImagePlus className="h-4 w-4" />
                          <span className="sr-only">Analyze image with AI</span>
                        </Button>

                        {/* Record audio */}
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-9 w-9 rounded-xl touch-manipulation sm:h-9 sm:w-9"
                          disabled={busy}
                          onClick={() => setShowAudioRecorder(true)}
                          title="Record audio"
                        >
                          <Mic className="h-4 w-4" />
                          <span className="sr-only">Record audio</span>
                        </Button>

                        {/* Voice chat */}
                        <Button
                          type="button"
                          size="icon"
                          variant={isVoiceChatActive ? 'destructive' : 'ghost'}
                          className={cn('h-9 w-9 rounded-xl touch-manipulation sm:h-9 sm:w-9', isListening && 'animate-pulse')}
                          disabled={!recognitionRef.current}
                          onClick={() => setIsVoiceChatActive(previous => !previous)}
                          aria-pressed={isVoiceChatActive}
                          title={isVoiceChatActive ? 'Stop voice chat' : 'Start voice chat'}
                        >
                          <span className={cn('flex h-4 w-4 items-center justify-center rounded-full', isListening && 'bg-white/80')}>
                            <span className={cn('h-2 w-2 rounded-full bg-current', isListening && 'bg-destructive')} />
                          </span>
                          <span className="sr-only">{isVoiceChatActive ? 'Stop voice chat' : 'Start voice chat'}</span>
                        </Button>
                      </div>

                      <div className="ml-auto flex items-center gap-2">
                        <span className="hidden text-[11px] text-muted-foreground md:inline">
                          {isReadingAttachments
                            ? 'Reading PDF…'
                            : isAnalyzingImage
                              ? 'Analyzing image…'
                              : isPreparingImage
                                ? 'Preparing file…'
                                : 'Enter to send · Shift+Enter for a new line'}
                        </span>
                        {isLoading && onStop ? (
                          <Button
                            type="button"
                            variant="outline"
                            className="h-9 gap-1.5 rounded-xl px-3"
                            onClick={onStop}
                            title="Stop generating"
                          >
                            <Square className="h-3.5 w-3.5" />
                            Stop
                          </Button>
                        ) : (
                          <Button
                            type="submit"
                            size="icon"
                            className="h-11 w-11 rounded-xl shadow-sm touch-manipulation sm:h-9 sm:w-9"
                            disabled={isLoading || !canSend || isVoiceChatActive || isAnalyzingImage}
                            title="Send message"
                          >
                            <ArrowUp className="h-4 w-4" />
                            <span className="sr-only">Send message</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        </form>
      </Form>
    </>
  );
}
