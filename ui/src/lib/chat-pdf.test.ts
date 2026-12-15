/**
 * PDF attachments.
 *
 * The bug these guard against: a PDF attached with the paperclip was classified
 * as `'pdf'`, found to have no text reader, and handed back with an empty
 * `text` — so the chip appeared, the message went out, and the model answered a
 * question about a document it had never received. The user's conclusion was
 * that the AI was bad at reading PDFs. It had not been shown one.
 *
 * So the tests pin the three places that failure could return:
 *
 *   1. the size gate must match the analyzer's, or a file passes here and is
 *      rejected after a round trip,
 *   2. the prompt block must actually carry the answer, under a heading that
 *      names the file,
 *   3. an analyzer that *says* it failed — with a 200 and error text in
 *      `answer` — must be treated as a failure, not as content.
 */

import {describe, expect, it, vi, afterEach} from 'vitest';

import {
  DEFAULT_PDF_QUESTION,
  MAX_PDF_ANSWER_CHARS,
  MAX_PDF_BYTES,
  analyzePdf,
  describePdfForPrompt,
  describePdfsForPrompt,
  pdfQuestionFor,
  pdfRejectionReason,
  type PendingPdf,
} from './chat-pdf';

const pdf = (overrides: Partial<PendingPdf> = {}): PendingPdf => ({
  id: 'pdf_1',
  name: 'contract.pdf',
  dataUri: 'data:application/pdf;base64,AAA',
  sizeBytes: 1024,
  ...overrides,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('size gate', () => {
  it('accepts a file inside the analyzer limit', () => {
    expect(pdfRejectionReason({name: 'a.pdf', size: 1024})).toBeNull();
    expect(pdfRejectionReason({name: 'a.pdf', size: MAX_PDF_BYTES})).toBeNull();
  });

  it('refuses a file the analyzer would refuse, before the round trip', () => {
    const reason = pdfRejectionReason({name: 'big.pdf', size: MAX_PDF_BYTES + 1});
    expect(reason).toContain('big.pdf');
    expect(reason).toContain('5 MB');
  });

  it('refuses an empty file', () => {
    expect(pdfRejectionReason({name: 'empty.pdf', size: 0})).toContain('empty');
  });
});

describe('prompt block', () => {
  it('names the file and carries the reading', () => {
    const block = describePdfForPrompt('invoice.pdf', 'Total due: ₹4,200 by 3 March.');
    expect(block).toContain('invoice.pdf');
    expect(block).toContain('₹4,200 by 3 March');
    // The heading shape chat-files.ts already uses for a text attachment.
    expect(block.startsWith('--- Attached PDF: invoice.pdf')).toBe(true);
  });

  it('produces nothing for an empty reading, rather than a bare heading', () => {
    expect(describePdfForPrompt('x.pdf', '   ')).toBe('');
  });

  it('caps a long reading and says it did', () => {
    const block = describePdfForPrompt('long.pdf', 'x'.repeat(MAX_PDF_ANSWER_CHARS + 500));
    expect(block).toContain('[truncated');
    expect(block.length).toBeLessThan(MAX_PDF_ANSWER_CHARS + 400);
  });

  it('joins several documents and drops the empty ones', () => {
    const block = describePdfsForPrompt([
      {name: 'a.pdf', answer: 'first reading'},
      {name: 'b.pdf', answer: ''},
      {name: 'c.pdf', answer: 'third reading'},
    ]);
    expect(block).toContain('a.pdf');
    expect(block).toContain('c.pdf');
    expect(block).not.toContain('b.pdf');
  });
});

describe('the question put to a document', () => {
  it("uses the user's own words when they wrote some", () => {
    expect(pdfQuestionFor('  What is the notice period?  ')).toBe('What is the notice period?');
  });

  it('falls back to a summary when they wrote nothing', () => {
    expect(pdfQuestionFor('   ')).toBe(DEFAULT_PDF_QUESTION);
    expect(pdfQuestionFor('')).toBe(DEFAULT_PDF_QUESTION);
  });
});

describe('analyzing a PDF', () => {
  it('returns the answer from a successful read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({answer: 'The notice period is 30 days.'}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      })),
    );

    const result = await analyzePdf(pdf(), 'What is the notice period?');
    expect(result).toEqual({answer: 'The notice period is 30 days.'});
  });

  it('sends the data URI and the question the route expects', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({answer: 'ok'}), {status: 200}));
    vi.stubGlobal('fetch', fetchMock);

    await analyzePdf(pdf({dataUri: 'data:application/pdf;base64,ZZZ'}), 'Summarise this');

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/ai/pdf-analyzer');
    const body = JSON.parse(String(init.body));
    expect(body.pdfDataUri).toBe('data:application/pdf;base64,ZZZ');
    expect(body.question).toBe('Summarise this');
  });

  it('substitutes the default question rather than sending an empty one', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({answer: 'ok'}), {status: 200}));
    vi.stubGlobal('fetch', fetchMock);

    await analyzePdf(pdf(), '   ');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).question).toBe(DEFAULT_PDF_QUESTION);
  });

  /**
   * The flow reports its own failures as a 200 with the error in `answer`.
   * Treating that as content would put "Unable to read the PDF" in the prompt
   * above the user's question — worse than saying the attachment failed.
   */
  it('treats "Unable to read the PDF" as a failure, not an answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            answer: 'Unable to read the PDF. Please ensure the file is a valid PDF document and try again.',
          }),
          {status: 200},
        ),
      ),
    );

    const result = await analyzePdf(pdf(), 'summarise');
    expect('error' in result).toBe(true);
  });

  it('surfaces the route error rather than reporting success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({error: 'PDF size (9.10MB) exceeds 5MB limit'}), {status: 500}),
      ),
    );

    const result = await analyzePdf(pdf(), 'summarise');
    expect('error' in result && result.error).toContain('5MB');
  });

  it('reports an empty body as a failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({}), {status: 200})));
    const result = await analyzePdf(pdf(), 'summarise');
    expect('error' in result).toBe(true);
  });

  it('reports a network failure without throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    const result = await analyzePdf(pdf(), 'summarise');
    expect('error' in result && result.error).toBe('offline');
  });
});
