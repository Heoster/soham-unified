/**
 * Image attachments actually reaching the model.
 *
 * The report was "attached images are not working as they should be". What was
 * happening: the composer sent `{name, type, sizeBytes}` to `/chat/stream`, the
 * backend destructured `{message, settings}` and dropped the rest, and the model
 * answered a question about a picture it had never been shown. The thumbnail
 * rendered — the data URL lives in the browser — so the attachment *looked*
 * fine while contributing nothing.
 *
 * The fix reads the image through the vision route and folds that text into the
 * prompt. These tests pin the parts that would silently regress:
 *
 *   1. which images are worth sending (the route caps at 5 MB),
 *   2. that a failed read is reported as a failure rather than pasted in as an
 *      answer,
 *   3. that the prompt block is labelled with the file and is not just a
 *      heading.
 */

import {describe, expect, it, vi, afterEach} from 'vitest';

import {
  MAX_VISION_BYTES,
  dataUrlBytes,
  describeImageForPrompt,
  describeImagesForPrompt,
  isReadableImage,
  readImage,
  type ImageReading,
} from './chat-vision';
import type {MessageAttachment} from '@/lib/types';

const image = (overrides: Partial<MessageAttachment> = {}): MessageAttachment => ({
  id: 'att_1',
  name: 'screenshot.png',
  type: 'image/png',
  dataUrl: 'data:image/png;base64,AAAABBBB',
  sizeBytes: 6,
  ...overrides,
});

/** A data URL of at most `bytes` (base64 is 4 chars per 3 bytes). */
function dataUrlOfSize(bytes: number): string {
  return `data:image/png;base64,${'A'.repeat(Math.ceil((bytes * 4) / 3))}`;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('choosing which images to read', () => {
  it('reads a normal attached image', () => {
    expect(isReadableImage(image())).toBe(true);
  });

  it('skips anything that is not an image', () => {
    expect(isReadableImage(image({type: 'application/pdf', dataUrl: 'pdf:x'}))).toBe(false);
    expect(isReadableImage(image({type: 'text/plain', dataUrl: 'text:x'}))).toBe(false);
  });

  it('skips a non-data URL, which cannot be decoded', () => {
    expect(isReadableImage(image({dataUrl: 'blob:http://localhost/abc'}))).toBe(false);
    expect(isReadableImage(image({dataUrl: 'file:x.png'}))).toBe(false);
  });

  /**
   * GIFs are kept at full size by `fileToAttachment` rather than re-encoded, so
   * they routinely exceed the route's cap. Sending one only to have it rejected
   * after a round trip adds a failure message and no reading.
   */
  it('skips GIFs, which are never re-encoded and routinely over the cap', () => {
    expect(isReadableImage(image({type: 'image/gif'}))).toBe(false);
  });

  it('skips an image over the vision route cap', () => {
    const oversized = image({dataUrl: dataUrlOfSize(MAX_VISION_BYTES + 1024)});
    expect(isReadableImage(oversized)).toBe(false);

    const inside = image({dataUrl: dataUrlOfSize(MAX_VISION_BYTES - 1024)});
    expect(isReadableImage(inside)).toBe(true);
  });

  it('measures a data URL the way the route does', () => {
    // 8 base64 characters decode to 6 bytes.
    expect(dataUrlBytes('data:image/png;base64,AAAABBBB')).toBe(6);
    expect(dataUrlBytes('not-a-data-url')).toBe(0);
  });
});

describe('the prompt block', () => {
  const reading: ImageReading = {
    id: 'att_1',
    name: 'receipt.png',
    recognizedContent: 'A photograph of a printed receipt.',
    solution: 'Total: ₹1,240. Paid by card.',
  };

  it('names the file and carries what was seen', () => {
    const block = describeImageForPrompt(reading);
    expect(block).toContain('receipt.png');
    expect(block).toContain('A photograph of a printed receipt.');
    expect(block).toContain('Total: ₹1,240');
  });

  it('prints a description once when the reading repeats it', () => {
    const block = describeImageForPrompt({
      ...reading,
      recognizedContent: 'A red square.',
      solution: 'A red square.',
    });
    const occurrences = block.split('A red square.').length - 1;
    expect(occurrences).toBe(1);
  });

  it('keeps two images apart', () => {
    const block = describeImagesForPrompt([
      reading,
      {id: 'att_2', name: 'chart.png', recognizedContent: 'A line chart.', solution: ''},
    ]);
    expect(block).toContain('receipt.png');
    expect(block).toContain('chart.png');
  });
});

describe('reading an image', () => {
  it('returns what the vision model saw', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            recognizedContent: 'A blue error dialog.',
            solution: 'It says: connection refused.',
            isSolvable: true,
          }),
          {status: 200},
        ),
      ),
    );

    const result = await readImage(image());
    expect('error' in result).toBe(false);
    if (!('error' in result)) {
      expect(result.recognizedContent).toContain('blue error dialog');
      expect(result.solution).toContain('connection refused');
      expect(result.name).toBe('screenshot.png');
    }
  });

  it('sends the image to the vision route', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({recognizedContent: 'x', solution: 'y'}), {status: 200}),
    );
    vi.stubGlobal('fetch', fetchMock);

    await readImage(image({dataUrl: 'data:image/png;base64,QQQQ'}), 'what does this say?');

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/ai/image-solver');
    const body = JSON.parse(String(init.body));
    expect(body.imageDataUri).toBe('data:image/png;base64,QQQQ');
    expect(body.question).toBe('what does this say?');
  });

  /**
   * The flow's own failure mode: 200 OK with `recognizedContent` set to
   * "Unable to process image". Pasting that into a prompt would tell the user's
   * model that the picture failed to load, in a message that claims the picture
   * is attached.
   */
  it('treats the "Unable to process image" marker as a failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            recognizedContent: 'Unable to process image',
            solution: 'Image size (7.10MB) exceeds 5MB limit',
            isSolvable: false,
          }),
          {status: 200},
        ),
      ),
    );

    const result = await readImage(image());
    expect('error' in result && result.error).toContain('5MB');
  });

  it('reports an HTTP error rather than inventing a reading', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({error: 'Google vision model is not configured.'}), {
          status: 500,
        }),
      ),
    );

    const result = await readImage(image());
    expect('error' in result && result.error).toContain('not configured');
  });

  it('reports an empty response as a failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({}), {status: 200})),
    );
    const result = await readImage(image());
    expect('error' in result).toBe(true);
  });

  it('reports a network failure without throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline');
      }),
    );
    const result = await readImage(image());
    expect('error' in result && result.error).toBe('offline');
  });
});
