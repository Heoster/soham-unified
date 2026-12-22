/**
 * PDF attachments in the chat composer.
 *
 * A PDF attached with the paperclip used to be a dead end. `prepareFileAttachment`
 * classifies it as `'pdf'`, finds no text reader for it, and hands back an
 * attachment whose `text` is empty — so the file showed up as a chip, the
 * message went out with nothing from the document in it, and the reply ignored
 * whatever the user had just attached. The note ("PDF text is not read here.
 * Use the PDF Analyzer for the full document.") was honest but useless: the
 * user had already chosen the paperclip.
 *
 * There is a server-side reader in this repo — `enhancedPdfAnalyzer`, behind
 * `/api/ai/pdf-analyzer` — and it takes the document as a data URI and a
 * question. That is the whole mechanism this module wires up: read the file as
 * a data URI, keep it beside the attachment, and when the user finally presses
 * send with a real question, ask the analyzer that question.
 *
 * What this deliberately does NOT do:
 *
 *   • send the bytes through the chat backend. `/chat/stream` reads `message`
 *     and `settings` and drops everything else, so a PDF has to travel as text
 *     in the prompt — which is exactly what the analyzer's answer is.
 *   • run on attach. A PDF picked only to be looked at should not cost a
 *     vision call, and a user who attaches two documents and then types one
 *     question wants that question answered about both, not "summarise this"
 *     twice.
 *   • read a PDF the browser cannot read. Encrypted, scan-only and malformed
 *     files fail here and say so on the attachment, rather than quietly
 *     contributing an empty string to the prompt.
 */

import { authedFetch } from '@/lib/client-authed-fetch';

/** Mirrors the cap enforced in `enhanced-pdf-analyzer.ts`. */
export const MAX_PDF_BYTES = 5 * 1024 * 1024;

/** How much of an analyzer answer is folded into one message. */
export const MAX_PDF_ANSWER_CHARS = 12_000;

/**
 * The question asked when the user attaches a PDF and sends no text of their
 * own. "Summarise" is what almost everyone means by attaching a document.
 */
export const DEFAULT_PDF_QUESTION = 'Summarise this document in detail, then list its key points.';

/** One PDF waiting to be sent, keyed by the attachment id it belongs to. */
export type PendingPdf = {
  /** Matches `MessageAttachment.id`, so removing the chip drops the PDF too. */
  id: string;
  name: string;
  /** `data:application/pdf;base64,…` — what the analyzer route expects. */
  dataUri: string;
  sizeBytes: number;
};

/**
 * Why a PDF cannot travel with this message, or `null` when it can.
 *
 * The size limit is the analyzer's, not the composer's: checks that pass here
 * and fail there would let a user attach a file, press send, and wait out a
 * request that was never going to be accepted.
 */
export function pdfRejectionReason(file: {
  name?: string;
  size: number;
  type?: string;
}): string | null {
  if (file.size > MAX_PDF_BYTES) {
    const mb = (file.size / 1024 / 1024).toFixed(1);
    return `${file.name ?? 'This PDF'} is ${mb} MB. PDFs up to ${
      MAX_PDF_BYTES / 1024 / 1024
    } MB can be read in chat.`;
  }
  if (file.size === 0) {
    return `${file.name ?? 'This PDF'} is empty.`;
  }
  return null;
}

/**
 * Read a PDF as the data URI the analyzer route takes.
 *
 * `readAsDataURL` reports the file's own MIME type, and files dragged from some
 * systems arrive as `application/octet-stream` even though they are PDFs. The
 * analyzer validates the prefix with a regex, so the prefix is normalised here
 * rather than letting a correct file fail on a wrong label.
 */
export function readPdfAsDataUri(file: Blob & {name?: string}): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      if (!result.startsWith('data:') || comma === -1) {
        reject(new Error('That file could not be read as a PDF.'));
        return;
      }
      resolve(`data:application/pdf;base64,${result.slice(comma + 1)}`);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the PDF'));
    reader.readAsDataURL(file);
  });
}

/**
 * The block folded into the outgoing message for one analyzed PDF.
 *
 * Same shape as `describeAttachmentsForPrompt` uses for text files — a heading
 * then a body — because the backend strips injected context by marker and the
 * model already reads that layout. The heading names the file so the reply can
 * refer to "the invoice" rather than "the attached file".
 */
export function describePdfForPrompt(name: string, answer: string): string {
  const trimmed = answer.trim();
  if (!trimmed) return '';

  const body =
    trimmed.length > MAX_PDF_ANSWER_CHARS
      ? `${trimmed.slice(0, MAX_PDF_ANSWER_CHARS)}\n[truncated: only the beginning of this document's analysis is included]`
      : trimmed;

  return `--- Attached PDF: ${name}\n${body}`;
}

/**
 * Join the per-file blocks into the one string that goes above the user's text.
 *
 * Kept separate from `describeAttachmentsForPrompt` because the two blocks
 * carry different kinds of content — extracted text there, a model's reading of
 * a document here — and a reply that quotes one should not be mistaken for the
 * other.
 */
export function describePdfsForPrompt(
  files: Array<{name: string; answer: string}>,
): string {
  return files
    .map(file => describePdfForPrompt(file.name, file.answer))
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Ask the analyzer about one PDF.
 *
 * The route returns `{answer}` even when it fails — its own error text lands in
 * `answer` — so an HTTP 200 is not proof the document was read. The two
 * "unable" phrasings the flow emits are treated as failures here, because a
 * message that says "Unable to read the PDF" above the user's question is worse
 * than one that says the attachment could not be read.
 */
export async function analyzePdf(
  pdf: PendingPdf,
  question: string,
  signal?: AbortSignal,
): Promise<{answer: string} | {error: string}> {
  try {
    const response = await authedFetch('/api/ai/pdf-analyzer', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        pdfDataUri: pdf.dataUri,
        /*
         * `question || default` was not enough: a composer holding only spaces
         * is truthy, so the analyzer received "   " as its question and
         * answered nothing useful. Trim before deciding.
         */
        question: question.trim() || DEFAULT_PDF_QUESTION,
      }),
      signal,
    });

    const body = (await response.json().catch(() => null)) as
      | {answer?: unknown; error?: unknown}
      | null;

    if (!response.ok) {
      const message =
        typeof body?.error === 'string' && body.error.trim()
          ? body.error.trim()
          : 'The document could not be read.';
      return {error: message};
    }

    const answer = typeof body?.answer === 'string' ? body.answer.trim() : '';
    if (!answer) return {error: 'The document could not be read.'};
    if (/^unable to (read|analy[sz]e) the (pdf|document)/i.test(answer)) {
      return {error: answer};
    }

    return {answer};
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return {error: 'Reading the PDF was cancelled.'};
    }
    return {
      error:
        error instanceof Error
          ? error.message
          : 'The document could not be read. Check your connection and try again.',
    };
  }
}

/**
 * The question to ask a PDF, given what the user typed.
 *
 * Their own words when they wrote some — a user who attaches a contract and
 * types "what is the notice period?" wants that answered, not a summary. The
 * default otherwise.
 */
export function pdfQuestionFor(userText: string): string {
  const trimmed = userText.trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_PDF_QUESTION;
}
