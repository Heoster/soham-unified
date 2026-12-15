/**
 * Export formats.
 *
 * Every assertion here corresponds to something the old exporter got wrong, so
 * a regression shows up as a named failure rather than a file that looks odd.
 */

import { describe, expect, it } from 'vitest';

import {
  EXPORT_MIME,
  exportFilename,
  messageToHtml,
  messageToMarkdown,
  messageToPlainText,
  messageToPlainTextBody,
} from './message-export';

const RICH = `## Quick Answer

Use **Promise.all** for parallel work, and see [the docs](https://example.com/guide).

\`\`\`js
const x = 1 < 2 && "a";
\`\`\`

- first item
- second item
  - nested

3. three
4. four

| Name | Value |
|------|-------|
| a    | 1     |

> A quote.

Tag: <script>alert(1)</script> and <img src=x onerror=alert(2)>
`;

const base = {role: 'assistant' as const, createdAt: '2026-11-18T10:00:00.000Z', modelUsed: 'qwen3.8-27b'};

describe('messageToHtml', () => {
  const html = messageToHtml({...base, content: RICH});

  it('is a complete standalone document', () => {
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html.trimEnd().endsWith('</html>')).toBe(true);
    expect(html).toContain('<meta charset="UTF-8">');
    // Self-contained: an exported file is often opened with no network.
    expect(html).toContain('<style>');
  });

  it('converts every Markdown construct the old regex chain dropped', () => {
    // These five were silently left as literal Markdown inside a <p>.
    expect(html).toContain('<h2>Quick Answer</h2>');
    expect(html).toContain('<strong>Promise.all</strong>');
    expect(html).toContain('href="https://example.com/guide"');
    expect(html).toContain('<ul>');
    // `start="3"` is intentional: the list begins at 3 in the source, and a
    // converter that always emits `<ol>` renumbers it.
    expect(html).toContain('<ol start="3">');
    expect(html).toContain('<table>');
    expect(html).toContain('<th>Name</th>');
    expect(html).toContain('<blockquote>');
  });

  it('renders fenced code as a block, with the language attached', () => {
    expect(html).toContain('<pre>');
    expect(html).toMatch(/<code[^>]*language-js/);
    // The old exporter turned the fence into empty <code></code> tags.
    expect(html).not.toContain('```');
  });

  it('leaves no Markdown syntax in the output', () => {
    expect(html).not.toContain('##');
    expect(html).not.toContain('**');
    expect(html).not.toMatch(/^\|.*\|$/m);
  });

  it('escapes code content rather than letting it become markup', () => {
    // `1 < 2` must survive as text; an unescaped `<` would swallow the rest.
    // hast emits either `&lt;` or the numeric `&#x3C;` depending on context,
    // so assert on the absence of the raw sequence rather than on one spelling.
    // hast escapes to numeric entities inside code: `&#x3C;` and `&#x26;`.
    // Assert on the absence of the raw sequences, which is the property that
    // matters, rather than on one particular entity spelling.
    expect(html).not.toContain('1 < 2');
    expect(html).not.toContain('&&');
    expect(html).toMatch(/1 &#x3C; 2/);
  });

  it('strips script tags and event handlers', () => {
    /*
     * The old exporter interpolated raw content into the template, so a reply
     * containing <script> produced a file that executed it on open. This is the
     * regression guard for that hole.
     */
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('<img src=x');
  });

  it('escapes metadata it writes itself', () => {
    const evil = messageToHtml({
      ...base,
      content: 'hi',
      modelUsed: '<script>alert("model")</script>',
    });
    expect(evil).not.toContain('<script>alert');
    expect(evil).toContain('&lt;script&gt;');
  });

  it('handles an empty reply without throwing', () => {
    expect(() => messageToHtml({...base, content: ''})).not.toThrow();
    expect(messageToHtml({...base, content: ''})).toContain('</html>');
  });

  it('titles a user message differently from a reply', () => {
    const user = messageToHtml({...base, role: 'user', content: 'hello'});
    expect(user).toContain('<title>SOHAM — your message</title>');
    expect(messageToHtml({...base, content: 'hello'})).toContain('<title>SOHAM — AI response</title>');
  });
});

describe('messageToPlainText', () => {
  const text = messageToPlainText({...base, content: RICH});

  it('contains no Markdown syntax', () => {
    // The old version returned message.content verbatim.
    expect(text).not.toContain('##');
    expect(text).not.toContain('**');
    expect(text).not.toContain('```');
    expect(text).not.toContain('|------|');
  });

  it('keeps headings as bare lines', () => {
    expect(text).toContain('Quick Answer');
  });

  it('numbers ordered lists from the number Markdown gave', () => {
    // The source starts at 3; relabelling it "1." would be a lie.
    expect(text).toContain('3. three');
    expect(text).toContain('4. four');
  });

  it('bullets unordered lists, including nesting', () => {
    expect(text).toContain('• first item');
    expect(text).toContain('• second item');
    expect(text).toMatch(/nested/);
  });

  it('puts one item per line, with no blank line between items', () => {
    // A list read as a sequence of paragraphs is not a list.
    expect(text).toMatch(/• first item\n• second item/);
  });

  it('keeps link targets, since a .txt has nothing to click', () => {
    expect(text).toContain('https://example.com/guide');
    expect(text).toContain('the docs (');
  });

  it('keeps table rows, one per line', () => {
    expect(text).toMatch(/Name \| Value/);
    expect(text).toMatch(/a \| 1/);
  });

  it('keeps code content and drops the fence', () => {
    expect(text).toContain('const x = 1 < 2 && "a";');
  });

  it('ends with attribution', () => {
    expect(text).toContain('Generated by SOHAM');
  });

  it('never emits more than one blank line in a row', () => {
    expect(text).not.toMatch(/\n{3,}/);
  });
});

describe('messageToPlainTextBody', () => {
  it('omits the attribution footer', () => {
    // Used for the share summary and clipboard, where a footer is noise.
    const body = messageToPlainTextBody({...base, content: 'Just a line.'});
    expect(body).toBe('Just a line.');
    expect(body).not.toContain('Generated by');
  });
});

describe('messageToMarkdown', () => {
  const md = messageToMarkdown({...base, content: RICH});

  it('preserves the reply verbatim', () => {
    expect(md).toContain('## Quick Answer');
    expect(md).toContain('**Promise.all**');
    expect(md).toContain('| Name | Value |');
    expect(md).toContain('[the docs](https://example.com/guide)');
  });

  it('adds front matter instead of a competing H1', () => {
    /*
     * The old exporter prefixed "# AI Response", so every file had two H1s and
     * the reply's own title was demoted to second place.
     */
    expect(md.startsWith('---\n')).toBe(true);
    expect(md).not.toContain('# AI Response');
    expect(md.split('\n').filter(line => /^# /.test(line))).toHaveLength(0);
  });

  it('carries the metadata', () => {
    expect(md).toContain('model: qwen3.8-27b');
    expect(md).toContain('created: 2026-11-18');
    expect(md).toContain('source: https://soham-ai.vercel.app');
  });

  it('closes the front matter so the body renders', () => {
    // Three delimiter lines: open, fields, close.
    expect((md.match(/^---$/gm) ?? []).length).toBe(2);
  });

  it('works with no metadata at all', () => {
    const bare = messageToMarkdown({role: 'assistant', content: 'x'});
    expect(bare).toContain('---');
    expect(bare).toContain('x');
  });
});

describe('exportFilename', () => {
  it('derives the name from the first line', () => {
    expect(exportFilename({...base, content: '## Quick Answer\n\nbody'}, 'html')).toBe(
      'quick-answer-2026-11-18.html',
    );
  });

  it('strips characters that are illegal or hidden on some platform', () => {
    const name = exportFilename({...base, content: 'What is a/b: c?d'}, 'txt');
    // No path separator, no colon, no question mark, no leading dot.
    expect(name).not.toMatch(/[/:?]/);
    expect(name.startsWith('.')).toBe(false);
  });

  it('falls back when the reply has no usable text', () => {
    expect(exportFilename({...base, content: ''}, 'md')).toMatch(/^soham-response-\d{4}-\d{2}-\d{2}\.md$/);
  });

  it('names a user message differently', () => {
    expect(exportFilename({...base, role: 'user', content: ''}, 'txt')).toMatch(/^soham-question-/);
  });

  it('gives each format its own extension', () => {
    for (const ext of ['html', 'md', 'txt'] as const) {
      expect(exportFilename({...base, content: 'hello'}, ext).endsWith(`.${ext}`)).toBe(true);
    }
  });
});

describe('EXPORT_MIME', () => {
  it('declares UTF-8, because replies contain emoji and non-Latin text', () => {
    for (const type of Object.values(EXPORT_MIME)) {
      expect(type).toContain('charset=utf-8');
    }
  });

  it('uses text/markdown for .md rather than text/plain', () => {
    expect(EXPORT_MIME.md).toContain('text/markdown');
  });
});
