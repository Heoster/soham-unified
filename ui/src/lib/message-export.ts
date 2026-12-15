/**
 * Turning a chat reply into a file the user can keep.
 *
 * ── What was wrong ────────────────────────────────────────────────────────────
 *
 * The old exporters were three local functions inside `message-share.tsx`, and
 * all three were broken in ways that only show up once a reply is more than a
 * paragraph of prose:
 *
 *   • **Text** returned `message.content` verbatim — so a `.txt` opened in
 *     Notepad contained `## Heading`, `**bold**`, `- item` and ``` fences.
 *     The point of a text export is that it reads as plain text.
 *
 *   • **HTML** was a chain of `.replace()` calls. It understood `**bold**`,
 *     `*italic*` and `` `code` ``, and nothing else. Headings, lists, tables,
 *     links, blockquotes and fenced blocks all survived as literal Markdown
 *     inside a `<p>`. Worse, the content was interpolated with no escaping, so
 *     a reply containing `<script>` produced an HTML file that ran it — a
 *     stored-XSS hole in anything that opened the download.
 *
 *   • **Markdown** wrapped the content in a date header and a footer, which is
 *     fine, but used a fixed `# AI Response` title even when the reply opened
 *     with its own heading, producing two H1s.
 *
 * ── What replaces it ──────────────────────────────────────────────────────────
 *
 * A real Markdown pipeline: `remark-parse` (CommonMark) + `remark-gfm`
 * (tables, strikethrough, task lists, autolinks) → `remark-rehype` →
 * `rehype-sanitize` → `hast-util-to-html`. The sanitiser is not optional here;
 * it is the reason the exported file is safe to open. The same tree that
 * produces the HTML also produces the plain text, so the two can never disagree
 * about what the reply says.
 *
 * The pipeline runs in the browser (`message-share.tsx` is a client component),
 * so nothing here may import React or touch `window` at module scope.
 */

import type { Element, Root as HastRoot } from 'hast';
import { toHtml } from 'hast-util-to-html';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

import type { Message } from './types';

/** Anything this module needs from a message. Kept structural for testability. */
export type ExportableMessage = Pick<Message, 'content'> &
  Partial<Pick<Message, 'modelUsed' | 'createdAt' | 'role'>>;

const SITE = 'https://soham-ai.vercel.app';
const PRODUCT = 'SOHAM';

/**
 * Markdown → a sanitised hast tree.
 *
 * `remark-gfm` is what makes tables work: without it a Markdown table is just a
 * paragraph full of pipes, which is exactly what the old exporter produced.
 */
function parseMarkdown(markdown: string): HastRoot {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype)
    // Sanitise AFTER converting to HTML-shaped nodes, so the allow-list is
    // applied to real elements rather than to source text.
    .use(rehypeSanitize);

  return processor.runSync(processor.parse(markdown)) as HastRoot;
}

// ── HTML ──────────────────────────────────────────────────────────────────────

/**
 * The exported document's stylesheet.
 *
 * Deliberately plain and self-contained: an exported file has no access to the
 * app's CSS, and it will most often be opened somewhere with no network. System
 * fonts, one accent colour, and a code block that does not overflow.
 */
const EXPORT_CSS = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body {
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  line-height: 1.65;
  max-width: 46rem;
  margin: 0 auto;
  padding: 2rem 1.25rem 3rem;
  color: #1f2937;
  background: #ffffff;
}
header {
  border-bottom: 1px solid #e5e7eb;
  padding-bottom: 0.75rem;
  margin-bottom: 1.75rem;
}
h1, h2, h3, h4 { line-height: 1.3; margin: 1.75rem 0 0.75rem; }
h1 { font-size: 1.5rem; margin-top: 0; }
h2 { font-size: 1.3rem; }
h3 { font-size: 1.1rem; }
p, ul, ol, blockquote, table, pre { margin: 0 0 1rem; }
ul, ol { padding-left: 1.5rem; }
li { margin: 0.35rem 0; }
a { color: #2563eb; }
code {
  background: #f3f4f6;
  padding: 0.15em 0.4em;
  border-radius: 4px;
  font-family: ui-monospace, SFMono-Regular, 'Courier New', monospace;
  font-size: 0.9em;
}
pre {
  background: #f3f4f6;
  padding: 0.9rem 1rem;
  border-radius: 8px;
  overflow-x: auto;
}
pre code { background: none; padding: 0; font-size: 0.875em; }
blockquote {
  border-left: 3px solid #d1d5db;
  margin-left: 0;
  padding: 0.25rem 0 0.25rem 0.9rem;
  color: #4b5563;
}
table { border-collapse: collapse; width: 100%; display: block; overflow-x: auto; }
th, td { border: 1px solid #e5e7eb; padding: 0.45rem 0.65rem; text-align: left; }
th { background: #f9fafb; }
img { max-width: 100%; height: auto; }
hr { border: 0; border-top: 1px solid #e5e7eb; margin: 1.75rem 0; }
.meta { color: #6b7280; font-size: 0.8125rem; margin-top: 0.25rem; }
footer {
  border-top: 1px solid #e5e7eb;
  margin-top: 2.5rem;
  padding-top: 0.9rem;
  text-align: center;
  color: #6b7280;
  font-size: 0.8125rem;
}
@media (prefers-color-scheme: dark) {
  body { color: #e5e7eb; background: #111827; }
  header, footer, hr, th, td { border-color: #374151; }
  code, pre { background: #1f2937; }
  th { background: #1f2937; }
  blockquote { border-color: #4b5563; color: #9ca3af; }
  a { color: #93c5fd; }
  .meta, footer { color: #9ca3af; }
}
@media print {
  body { max-width: none; padding: 0; }
  pre { white-space: pre-wrap; }
  a { color: inherit; }
}
`.trim();

/** `<` → `&lt;` etc. Used for text this module writes itself, not for content. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** One line of metadata, or '' when there is nothing to say. */
function metaLine(label: string, value: string | undefined): string {
  if (!value) return '';
  return `      <div class="meta">${escapeHtml(label)}: ${escapeHtml(value)}</div>\n`;
}

/**
 * A standalone HTML document for one reply.
 *
 * The reply's own Markdown becomes sanitised HTML; the surrounding document is
 * assembled here with escaped metadata. Nothing from the model is ever placed
 * into the template as raw text.
 */
export function messageToHtml(message: ExportableMessage): string {
  const body = toHtml(parseMarkdown(message.content ?? ''));

  const title = message.role === 'user' ? 'SOHAM — your message' : 'SOHAM — AI response';
  const date = message.createdAt ? new Date(message.createdAt).toLocaleString() : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeHtml(title)}</title>
    <style>
${EXPORT_CSS}
    </style>
</head>
<body>
  <header>
    <h1>${escapeHtml(title.replace('SOHAM — ', ''))}</h1>
${metaLine('Date', date)}${metaLine('Model', message.modelUsed)}  </header>
  <main>
${body}
  </main>
  <footer>
    Generated by <strong>${PRODUCT}</strong> · <a href="${SITE}">${SITE.replace('https://', '')}</a>
  </footer>
</body>
</html>
`;
}

// ── Markdown ──────────────────────────────────────────────────────────────────

/**
 * YAML front matter + the reply's own Markdown.
 *
 * Front matter rather than a body title: a renderer that understands it (GitHub,
 * Obsidian, most editors) shows the metadata quietly, and one that does not
 * shows it as a heading — either way the reply's own first heading stays the
 * top-level one. The old exporter emitted `# AI Response` above it, so every
 * single exported file had two H1s.
 */
export function messageToMarkdown(message: ExportableMessage): string {
  const content = (message.content ?? '').trim();
  const date = message.createdAt ? new Date(message.createdAt).toISOString() : '';

  const lines = ['---'];
  if (date) lines.push(`created: ${date}`);
  if (message.modelUsed) lines.push(`model: ${message.modelUsed}`);
  lines.push(`source: ${SITE}`);
  lines.push('---', '');

  return `${lines.join('\n')}\n${content}\n`;
}

// ── Plain text ────────────────────────────────────────────────────────────────

const BLOCK = new Set([
  'p', 'div', 'section', 'article', 'header', 'footer', 'h1', 'h2', 'h3', 'h4',
  'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'table', 'thead', 'tbody',
  'tr', 'figure', 'figcaption', 'hr',
]);

/**
 * Walk the sanitised tree and emit text.
 *
 * Working from the parsed tree rather than from the Markdown source is what
 * makes a `.txt` readable: markers like `**`, `##` and the pipes of a table are
 * syntax, not content, and they simply do not exist at this level. List items
 * get a bullet, table rows become pipe-separated lines, fenced code keeps its
 * line breaks and loses its backticks.
 */
function treeToText(node: HastRoot | Element, depth = 0): string {
  const children = 'children' in node ? node.children : [];
  let out = '';

  for (const child of children) {
    if (child.type === 'text') {
      /*
       * Whitespace-only text nodes are the newlines BETWEEN elements in the
       * generated HTML — `hast` keeps `<li>a</li>\n<li>b</li>` as a real "\n"
       * text child. Emitting those here is what put a blank line between every
       * list item and every table row. They are layout, not content.
       */
      if (child.value.trim() === '') continue;
      out += child.value;
      continue;
    }
    if (child.type !== 'element') continue;

    const tag = child.tagName;

    if (tag === 'br') {
      out += '\n';
      continue;
    }

    // Links keep their target: in a .txt there is nothing to click, so a bare
    // "the docs" loses the only useful thing the author gave the reader.
    if (tag === 'a') {
      const label = treeToText(child, depth).trim();
      const href = typeof child.properties?.href === 'string' ? child.properties.href : '';
      if (!href) {
        out += label;
      } else if (!label || label === href) {
        out += href;
      } else {
        out += `${label} (${href})`;
      }
      continue;
    }

    // Images carry no text; their alt text is the only readable content.
    if (tag === 'img') {
      const alt = typeof child.properties?.alt === 'string' ? child.properties.alt : '';
      if (alt) out += `[${alt}]`;
      continue;
    }

    if (tag === 'hr') {
      out += '\n---\n\n';
      continue;
    }

    if (tag === 'li') {
      /*
       * Numbering is read from the parent's `start`, because a Markdown ordered
       * list may begin at any number — "3. step" is a real thing an answer does,
       * and silently relabelling it "1." would be wrong.
       */
      const parent = node as Element;
      const isOrdered = parent.tagName === 'ol';
      const startAt = Number(parent.properties?.start ?? 1);
      const index = children
        .filter((c): c is Element => c.type === 'element' && c.tagName === 'li')
        .indexOf(child);
      const marker = isOrdered ? `${startAt + index}.` : '•';
      // One line per item: a list is not a sequence of paragraphs.
      // Inner blocks may end with their own newlines; an item is one line.
      const text = treeToText(child, depth + 1)
        .replace(/\n{2,}/g, '\n')
        .replace(/^\n+|\n+$/g, '')
        .trim();
      out += `${'  '.repeat(depth)}${marker} ${text}\n`;
      continue;
    }

    if (tag === 'tr') {
      const cells = child.children
        .filter((c): c is Element => c.type === 'element' && (c.tagName === 'td' || c.tagName === 'th'))
        .map(cell => treeToText(cell, 0).replace(/\s+/g, ' ').trim());
      out += `${cells.join(' | ')}\n`;
      continue;
    }


    // Lists and tables own their line breaks; do not add more around them.
    if (tag === 'ul' || tag === 'ol') {
      const inner = treeToText(child, depth);
      out += `${out && !out.endsWith('\n') ? '\n' : ''}${inner}\n`;
      continue;
    }

    if (tag === 'table' || tag === 'thead' || tag === 'tbody') {
      const inner = treeToText(child, depth);
      out += `${out && !out.endsWith('\n') ? '\n' : ''}${inner}${tag === 'table' ? '\n' : ''}`;
      continue;
    }

    const inner = treeToText(child, depth);

    if (tag === 'pre') {
      out += `\n${inner.replace(/\n+$/, '')}\n\n`;
      continue;
    }

    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
      // A heading is its own line with a blank line after it.
      const text = inner.replace(/\s+/g, ' ').trim();
      if (text) out += `${out && !out.endsWith('\n\n') ? '\n' : ''}${text}\n\n`;
      continue;
    }

    out += inner;
    /*
     * A `p` that lives inside `li` or a table cell is a child of a block that
     * already draws its own line break. Adding one here produced a blank line
     * between every list item — correct for paragraphs, wrong for a list.
     */
    const nested = node.type === 'element' && (node.tagName === 'li' || node.tagName === 'td' || node.tagName === 'th' || node.tagName === 'blockquote');
    if (BLOCK.has(tag) && tag !== 'li' && !nested && !out.endsWith('\n\n')) out += '\n\n';
  }

  return out;
}

/** Collapse the blank-line runs the walker leaves behind, and trim. */
function tidy(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Readable plain text for a `.txt` or a clipboard paste.
 *
 * Headings are kept as their own lines without `#`, emphasis loses its markers,
 * links become `label (url)` so the address survives where there is no click,
 * and tables become aligned-ish pipe lines rather than a wall of Markdown.
 */
export function messageToPlainText(message: ExportableMessage): string {
  const tree = parseMarkdown(message.content ?? '');
  const body = tidy(treeToText(tree));

  const footer = `\n\n${'—'.repeat(3)}\nGenerated by ${PRODUCT} · ${SITE}`;

  // Link targets are injected before the walk so `text` nodes can stay text:
  // wrapping happens on the way out via the `a` case in the walker instead.
  return `${body}${footer}\n`;
}

/** The `text/plain` clipboard/summary form, without the footer branding. */
export function messageToPlainTextBody(message: ExportableMessage): string {
  return tidy(treeToText(parseMarkdown(message.content ?? '')));
}

// ── File metadata ─────────────────────────────────────────────────────────────

/**
 * A filename that survives every OS.
 *
 * Derived from the first heading or first line of the reply, so a folder of
 * exports is navigable. Everything that is not a letter, number or dash is
 * dropped: `/`, `:` and `?` are illegal or meaningful on some platform, and a
 * leading `.` would hide the file on Unix.
 */
export function exportFilename(message: ExportableMessage, extension: string): string {
  const firstLine =
    (message.content ?? '')
      .split('\n')
      .map(line => line.replace(/^[#>*\-\s]+/, '').trim())
      .find(line => line.length > 0) ?? '';

  const slug = firstLine
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

  const stamp = message.createdAt
    ? new Date(message.createdAt).toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);

  const base = slug || (message.role === 'user' ? 'soham-question' : 'soham-response');
  return `${base}-${stamp}.${extension}`;
}

/** MIME type per format. `text/markdown` is what editors expect for `.md`. */
export const EXPORT_MIME: Record<'txt' | 'md' | 'html', string> = {
  txt: 'text/plain;charset=utf-8',
  md: 'text/markdown;charset=utf-8',
  html: 'text/html;charset=utf-8',
};
