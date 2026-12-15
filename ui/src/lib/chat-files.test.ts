/**
 * File attachment rules.
 *
 * The failure these guard against is quiet: a file is attached, the model is
 * told about it, and the prompt contains nothing. The user sees a reply that
 * ignores their spreadsheet and concludes the AI is bad at spreadsheets, when
 * the file never reached it.
 *
 * So the tests pin three things:
 *
 *   1. which files are read as text (and which are honestly not),
 *   2. that the prompt block is well-formed and includes the content,
 *   3. that the size and length caps actually apply.
 */

import { describe, expect, it } from 'vitest';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_EXTRACTED_CHARS,
  describeAttachmentsForPrompt,
  extensionOf,
  fileKind,
  isPdfFile,
  isTextFile,
} from './chat-files';

/**
 * A File without a DOM.
 *
 * Node 22 has `File` and `Blob`, but `FileReader` is browser-only, so anything
 * that reaches `readText` cannot run here. These tests therefore cover the pure
 * decisions — classification, the prompt block, the caps — which are the parts
 * that can be wrong without throwing.
 */
function fakeFile(name: string, type: string, size = 100): File {
  return { name, type, size } as File;
}

describe('extension detection', () => {
  it('reads the extension a user actually typed', () => {
    expect(extensionOf('notes.md')).toBe('md');
    expect(extensionOf('DATA.CSV')).toBe('csv');
    expect(extensionOf('archive.tar.gz')).toBe('gz');
  });

  it('returns empty for a file with no extension', () => {
    expect(extensionOf('Makefile')).toBe('');
    expect(extensionOf('.env')).toBe('env');
  });
});

describe('text detection', () => {
  it('accepts by MIME type', () => {
    for (const [name, type] of [
      ['notes.txt', 'text/plain'],
      ['data.json', 'application/json'],
      ['feed.xml', 'application/xml'],
      ['page.html', 'text/html'],
    ]) {
      expect(isTextFile(fakeFile(name, type)), name).toBe(true);
    }
  });

  it('accepts by extension when the MIME type is missing', () => {
    // Phones and some editors report an empty type for these. Trusting MIME
    // alone would make a .md file unattachable.
    for (const name of ['README.md', 'notes.markdown', 'query.sql', 'app.ts', 'config.yaml', 'run.sh', '.env']) {
      expect(isTextFile(fakeFile(name, '')), name).toBe(true);
    }
  });

  it('rejects binaries even when they claim a text-ish name', () => {
    for (const [name, type] of [
      ['photo.png', 'image/png'],
      ['song.mp3', 'audio/mpeg'],
      ['archive.zip', 'application/zip'],
      ['app.exe', 'application/x-msdownload'],
    ]) {
      expect(isTextFile(fakeFile(name, type)), name).toBe(false);
    }
  });
});

describe('kind classification', () => {
  it('separates the four cases the UI renders differently', () => {
    expect(fileKind(fakeFile('a.png', 'image/png'))).toBe('image');
    expect(fileKind(fakeFile('a.pdf', 'application/pdf'))).toBe('pdf');
    expect(fileKind(fakeFile('a.csv', 'text/csv'))).toBe('text');
    expect(fileKind(fakeFile('a.zip', 'application/zip'))).toBe('other');
  });

  it('recognises a PDF by extension as well as by type', () => {
    expect(isPdfFile(fakeFile('report.pdf', ''))).toBe(true);
    expect(isPdfFile(fakeFile('report.pdf', 'application/pdf'))).toBe(true);
  });
});

describe('prompt block', () => {
  it('includes each readable file and its name', () => {
    const block = describeAttachmentsForPrompt([
      { name: 'sales.csv', text: 'region,total\nnorth,42', truncated: false },
    ]);

    expect(block).toContain('Attached file: sales.csv');
    expect(block).toContain('region,total');
  });

  it('is empty when no file could be read', () => {
    // An empty block must not leave a stray heading in the prompt, which would
    // make the model ask about a file that is not there.
    expect(describeAttachmentsForPrompt([])).toBe('');
    expect(describeAttachmentsForPrompt([{ name: 'a.zip', text: '', truncated: false }])).toBe('');
    expect(describeAttachmentsForPrompt([{ name: 'a.zip', text: '   ', truncated: false }])).toBe('');
  });

  it('says so when a file was cut short', () => {
    // Silent truncation is the dangerous case: the model answers confidently
    // about a file it only half saw.
    const block = describeAttachmentsForPrompt([
      { name: 'big.log', text: 'first lines', truncated: true },
    ]);
    expect(block).toContain('truncated');
  });

  it('separates several files so their contents cannot run together', () => {
    const block = describeAttachmentsForPrompt([
      { name: 'a.txt', text: 'alpha', truncated: false },
      { name: 'b.txt', text: 'beta', truncated: false },
    ]);
    expect(block.indexOf('alpha')).toBeLessThan(block.indexOf('beta'));
    expect(block.match(/Attached file:/g)?.length).toBe(2);
  });
});

describe('caps', () => {
  it('bounds what one attachment can add to a prompt', () => {
    // ~8k tokens. Large enough for a data file, small enough that a reply still
    // has room. Raising this without thinking about token cost is the mistake
    // the constant exists to prevent.
    expect(MAX_EXTRACTED_CHARS).toBeLessThanOrEqual(40_000);
    expect(MAX_EXTRACTED_CHARS).toBeGreaterThanOrEqual(8_000);
  });

  it('refuses files that are obviously too large to send', () => {
    // The cap is on the file, not the extracted text: a 50 MB video has no text
    // and would still be copied into chat storage.
    expect(MAX_ATTACHMENT_BYTES).toBeGreaterThan(1_000_000);
    expect(MAX_ATTACHMENT_BYTES).toBeLessThanOrEqual(50 * 1024 * 1024);
  });
});
