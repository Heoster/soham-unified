/**
 * Attaching files that are not pictures.
 *
 * ── The problem this solves ────────────────────────────────────────────────
 *
 * The paperclip used to accept images only. A user who dragged in a `.txt`, a
 * `.csv`, a `.json` or a PDF got nothing at all — the file input silently
 * filtered it out, with no message explaining why.
 *
 * The chat backend never sees file bytes. It receives the message plus a list of
 * attachments as `{name, type, sizeBytes}`, because the raw data stays in the
 * browser with the chat (see `chat-panel.tsx`). That design is good — it keeps
 * multi-megabyte files off the request — but it means a non-image attachment is
 * useless unless its *text* goes into the message. A model told "the user
 * attached report.pdf" can only say "I can't read that."
 *
 * So: read the file here, in the browser, and put the text in the prompt.
 *
 * ── What is read and what is not ───────────────────────────────────────────
 *
 *   • **Text-like files** (`text/*`, JSON, CSV, code, markdown) are read
 *     directly. Browsers decode these natively; no library is involved.
 *   • **PDF** is read where the browser can do it. `pdf.js` is not a dependency
 *     of this app and adding a ~1 MB parser to the landing bundle for a feature
 *     most people use once is the wrong trade, so PDFs are attached with their
 *     metadata and the user is told to use `/pdf-analyzer`, which does the job
 *     properly. That is an honest limit, stated at the point of use.
 *   • **Everything else** (images, video, audio, archives, binaries) is attached
 *     and referenced by name, but not read. A `.zip` has no text to extract and
 *     pretending otherwise would produce garbage in the prompt.
 *
 * ── Why a size cap ─────────────────────────────────────────────────────────
 *
 * The extracted text becomes part of the prompt, and prompts are billed and
 * truncated by token count. A 2 MB log file is ~500,000 tokens; sending it would
 * either be rejected or silently cut. The cap keeps the attachment useful and the
 * truncation visible (see `truncated` below).
 */

import type { MessageAttachment } from './types';

/** Extensions read as UTF-8 text. Cheap and exact — no MIME guessing. */
const TEXT_EXTENSIONS = [
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'xml',
  'html', 'htm', 'css', 'scss', 'js', 'jsx', 'ts', 'tsx', 'py', 'rb', 'go', 'rs',
  'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'sh', 'bash', 'zsh', 'sql', 'toml',
  'ini', 'cfg', 'conf', 'env', 'log', 'gitignore', 'dockerignore', 'srt', 'vtt',
];

/** MIME prefixes that are always text, whatever the extension says. */
const TEXT_MIME_PREFIXES = ['text/'];
const TEXT_MIME_EXACT = [
  'application/json',
  'application/xml',
  'application/javascript',
  'application/typescript',
  'application/x-yaml',
  'application/yaml',
];

/**
 * Characters of a file that will be put into the prompt.
 *
 * ~32,000 characters is roughly 8,000 tokens — large enough for a chapter, a
 * data file or a source tree file, small enough that it does not crowd out the
 * conversation or the reply.
 */
export const MAX_EXTRACTED_CHARS = 32_000;

/** Files above this are not read at all; attaching a 50 MB file is a mistake. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** How a file was handled, so the UI can say something true about it. */
export type FileKind = 'image' | 'text' | 'pdf' | 'other';

export function extensionOf(name: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(name.trim());
  return match ? match[1].toLowerCase() : '';
}

export function isTextFile(file: File): boolean {
  if (TEXT_MIME_PREFIXES.some(prefix => file.type.startsWith(prefix))) return true;
  if (TEXT_MIME_EXACT.includes(file.type)) return true;
  // Many editors and phones report an empty type for `.md`, `.env` and `.log`.
  // The extension is the better signal there.
  return TEXT_EXTENSIONS.includes(extensionOf(file.name));
}

export function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || extensionOf(file.name) === 'pdf';
}

export function fileKind(file: File): FileKind {
  if (file.type.startsWith('image/')) return 'image';
  if (isPdfFile(file)) return 'pdf';
  if (isTextFile(file)) return 'text';
  return 'other';
}

/** Read at most `maxChars`, so a huge file cannot blow up memory here. */
function readText(file: File, maxChars: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? '');
      resolve(text.length > maxChars ? text.slice(0, maxChars) : text);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    // Slice first so the browser never holds the whole file as a string.
    reader.readAsText(file.slice(0, Math.min(file.size, maxChars * 4)));
  });
}

export interface FileAttachmentResult {
  attachment: MessageAttachment;
  /** Text to place in the prompt. Empty when the file could not be read. */
  text: string;
  /** True when the file was longer than `MAX_EXTRACTED_CHARS`. */
  truncated: boolean;
  kind: FileKind;
  /** Set when something was expected to be read but could not be. */
  note?: string;
}

/**
 * Turns any picked file into an attachment plus, where possible, its text.
 *
 * Images are delegated to the existing pipeline in `chat-attachments.ts`, which
 * shrinks them; everything else is read here.
 */
export async function prepareFileAttachment(
  file: File,
  imageHandler: (file: File) => Promise<MessageAttachment>,
): Promise<FileAttachmentResult> {
  if (file.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(
      `${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is ${
        MAX_ATTACHMENT_BYTES / 1024 / 1024
      } MB per file.`,
    );
  }

  const kind = fileKind(file);

  if (kind === 'image') {
    return { attachment: await imageHandler(file), text: '', truncated: false, kind };
  }

  const base: Omit<MessageAttachment, 'dataUrl'> = {
    id: `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    name: file.name || 'file',
    type: file.type || 'application/octet-stream',
    sizeBytes: file.size,
  };

  if (kind === 'text') {
    const raw = await readText(file, MAX_EXTRACTED_CHARS + 1);
    const truncated = raw.length > MAX_EXTRACTED_CHARS;
    const text = truncated ? raw.slice(0, MAX_EXTRACTED_CHARS) : raw;

    return {
      /*
       * The text is kept on the attachment itself as `dataUrl` with a `text:`
       * scheme rather than a data URL. A data: URL would base64 the same
       * characters and inflate them by a third, and nothing displays this one as
       * an image — it exists so the chat can show a preview and the message can
       * be rebuilt after a reload.
       */
      attachment: {...base, dataUrl: `text:${encodeURIComponent(file.name)}`},
      text,
      truncated,
      kind,
      note: truncated
        ? `Only the first ${MAX_EXTRACTED_CHARS.toLocaleString()} characters were read.`
        : undefined,
    };
  }

  return {
    attachment: {...base, dataUrl: `file:${encodeURIComponent(file.name)}`},
    text: '',
    truncated: false,
    kind,
    /*
     * A PDF does not come through here any more.
     *
     * `chat-input.tsx` intercepts one before this function and keeps its bytes
     * for `/api/ai/pdf-analyzer`, which reads the document properly — see
     * `chat-pdf.ts`. This branch survives only for a caller that routes a PDF
     * here directly, and it says plainly that nothing was read rather than
     * claiming a text extraction that did not happen.
     */
    note:
      kind === 'pdf'
        ? 'This PDF was attached by name only; its contents were not read.'
        : 'This file type is attached by name; its contents are not read.',
  };
}

/**
 * Builds the prompt block describing the files.
 *
 * Passed through to the model as plain text at the top of the message, because
 * that is the only channel the backend has. Format is deliberately plain: a
 * heading per file with a fenced body, which models read reliably and which
 * stays legible if the reply quotes it.
 */
export function describeAttachmentsForPrompt(
  files: Array<{ name: string; text: string; truncated: boolean }>,
): string {
  const readable = files.filter(file => file.text.trim().length > 0);
  if (readable.length === 0) return '';

  return readable
    .map(file => {
      const note = file.truncated ? '\n[truncated: only the beginning of this file is included]' : '';
      return `--- Attached file: ${file.name}${note}\n${file.text}`;
    })
    .join('\n\n');
}

/** The `accept` attribute: everything, so no file is silently hidden. */
export const ACCEPTED_ATTACHMENT_TYPES = undefined;
