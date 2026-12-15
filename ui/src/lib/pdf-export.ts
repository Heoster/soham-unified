/**
 * PDF export.
 *
 * Prints a branded document through a hidden iframe, which is the only way to
 * produce a real multi-page PDF in the browser without pulling in a PDF
 * library (~1 MB) for one button.
 *
 * Two rules hold this file together:
 *
 *  1. Everything injected into the document is escaped or produced here. Model
 *     output routinely contains `<`, `>` and `&` — in code samples, in
 *     comparisons, in HTML it is explaining — and an unescaped insert silently
 *     corrupts the document.
 *  2. The document is built before the code fence handling, not after. Inline
 *     replacements applied first will rewrite the contents of a code block
 *     (a `**` in a comment becomes bold), which is why fence extraction happens
 *     first and the rest of the markdown only ever sees what is left.
 *
 * The mark is drawn as inline SVG rather than loaded from `/soham-logo.svg`:
 * a print iframe prints before an async image fetch is guaranteed to settle,
 * and a missing image prints as a broken box in the one document the user
 * chose to keep.
 */

import { type Message } from '@/lib/types';

export interface PDFExportOptions {
  message: Message;
  includeMetadata?: boolean;
  includeBranding?: boolean;
}

const SITE_URL = 'https://soham-ai.vercel.app';

/** The brand mark, inline so it prints without a network round trip. */
function sohamMark(size: number): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 1024 1024" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="pdf-orange" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FF7A00"/><stop offset="100%" stop-color="#FF9A2B"/>
    </linearGradient>
    <linearGradient id="pdf-green" x1="0%" y1="100%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#A8E400"/><stop offset="100%" stop-color="#C7F123"/>
    </linearGradient>
    <linearGradient id="pdf-blue" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#75C6DD"/><stop offset="100%" stop-color="#9ADAEA"/>
    </linearGradient>
    <clipPath id="pdf-right"><rect x="512" y="0" width="512" height="1024"/></clipPath>
  </defs>
  <g fill="none" stroke-width="112" stroke-linecap="round" stroke-linejoin="round">
    <path d="M 255 170 C 445 185 660 325 830 650" stroke="url(#pdf-orange)"/>
    <path d="M 235 800 C 210 555 305 380 420 255" stroke="url(#pdf-green)"/>
    <path d="M 260 640 C 470 725 700 760 880 595" stroke="url(#pdf-blue)"/>
    <path d="M 255 170 C 445 185 660 325 830 650" stroke="url(#pdf-orange)" clip-path="url(#pdf-right)"/>
  </g>
</svg>`;
}

/** Escape for HTML text and attribute contexts. */
function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Markdown to HTML, for print.
 *
 * Deliberately small: it covers what a chat reply actually uses, and anything
 * it does not recognise is escaped text rather than dropped. Fenced code is
 * lifted out first so nothing downstream can touch its contents.
 */
function renderMarkdown(raw: string): string {
  const fences: string[] = [];

  // 1. Lift code fences out of the stream, leaving an inert placeholder.
  let text = raw.replace(/```([^\n`]*)\n?([\s\S]*?)```/g, (_match, lang: string, body: string) => {
    const language = lang.trim().split(/\s+/)[0];
    const label = language ? `<span class="code-lang">${esc(language)}</span>` : '';
    fences.push(
      `<div class="code-block">${label}<pre><code>${esc(body.replace(/\n$/, ''))}</code></pre></div>`
    );
    // A token no markdown rule below can match.
    return `\u0000FENCE${fences.length - 1}\u0000`;
  });

  // 2. Escape, so model output cannot inject markup into the print document.
  text = esc(text);

  // 3. Block-level structure, before inline rules.
  text = text
    .replace(/^###### (.*)$/gim, '<h5>$1</h5>')
    .replace(/^##### (.*)$/gim, '<h5>$1</h5>')
    .replace(/^#### (.*)$/gim, '<h4>$1</h4>')
    .replace(/^### (.*)$/gim, '<h3>$1</h3>')
    .replace(/^## (.*)$/gim, '<h2>$1</h2>')
    .replace(/^# (.*)$/gim, '<h1>$1</h1>')
    .replace(/^\s*([-*_]){3,}\s*$/gim, '<hr>')
    .replace(/^&gt; ?(.*)$/gim, '<blockquote>$1</blockquote>');

  // 4. Tables (GFM). A header row, a separator row, then body rows.
  text = text.replace(
    /^\|(.+)\|[ \t]*\n\|[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|[ \t]*\n((?:\|.*\|[ \t]*(?:\n|$))*)/gm,
    (_match, header: string, _rules: string, body: string) => {
      const cells = (row: string) =>
        row.split('|').slice(1, -1).map((cell) => cell.trim());
      const head = cells(`|${header}|`);
      const rows = body
        .split('\n')
        .filter((line) => line.trim().startsWith('|'))
        .map(cells);
      return `\n\n<table class="md-table">
<thead><tr>${head.map((cell) => `<th>${cell}</th>`).join('')}</tr></thead>
<tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
</table>\n\n`;
    }
  );

  // 5. Lists. Consecutive items are grouped so they share one <ul>/<ol>.
  text = text.replace(/(?:^[ \t]*(?:[-*+]|\d+\.)[ \t]+.*(?:\n|$))+/gm, (block) => {
    const lines = block.replace(/\n$/, '').split('\n');
    const ordered = /^\s*\d+\./.test(lines[0]);
    const items = lines
      .map((line) => line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, ''))
      .map((line) => `<li>${line}</li>`)
      .join('');
    return `\n\n<${ordered ? 'ol' : 'ul'}>${items}</${ordered ? 'ol' : 'ul'}>\n\n`;
  });

  // 6. Inline.
  text = text
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s.,;:!?)]|$)/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s.,;:!?)]|$)/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');

  // 7. Paragraphs: remaining blank-line-separated runs that are not already
  //    block markup become <p>.
  const blocks = text.split(/\n{2,}/).map((chunk) => {
    const trimmed = chunk.trim();
    if (!trimmed) return '';
    if (/^<(h[1-5]|ul|ol|hr|blockquote|p|div|table)\b/.test(trimmed)) return trimmed;
    return `<p>${trimmed.replace(/\n/g, '<br>')}</p>`;
  });

  text = blocks.filter(Boolean).join('\n');

  // 8. Put the code blocks back. A placeholder that ended up alone in a
  //    paragraph is unwrapped first — a block element is not valid inside <p>,
  //    and browsers will close the paragraph early and misplace the rest.
  return text
    .replace(/<p>\s*\u0000FENCE(\d+)\u0000\s*<\/p>/g, '\u0000FENCE$1\u0000')
    .replace(/\u0000FENCE(\d+)\u0000/g, (_m, index: string) => fences[Number(index)] ?? '');
}

/** Readable file name: soham-2026-11-18-maths-question.pdf */
export function pdfFileName(message: Message): string {
  const stamp = (message.createdAt ? new Date(message.createdAt) : new Date())
    .toISOString()
    .slice(0, 10);
  const slug = message.content
    .replace(/[`*_#>\[\]()]/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .trim()
    .split(/\s+/)
    .slice(0, 6)
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return ['soham', stamp, slug].filter(Boolean).join('-').slice(0, 80);
}

function formatTimestamp(iso: string | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  // IST everywhere, including the exported document — see content-dates.ts.
  return date.toLocaleString('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function buildHTML(message: Message, includeMetadata: boolean, includeBranding: boolean): string {
  const content = renderMarkdown(message.content);
  const timestamp = formatTimestamp(message.createdAt);
  const sources = message.sources ?? [];

  // Tuple, not string[]: a bare array widens to string[] and loses the pair.
  const metaRows: Array<[string, string]> = [];
  if (timestamp) metaRows.push(['Generated', `${timestamp} IST`]);
  if (message.modelUsed) metaRows.push(['Model', message.modelUsed]);
  if (message.autoRouted) metaRows.push(['Routing', 'Auto — chosen by SOHAM']);
  if (message.modelCategory) metaRows.push(['Category', message.modelCategory]);
  if (message.agentTools?.length) metaRows.push(['Tools used', message.agentTools.join(', ')]);
  if (message.responseTime) metaRows.push(['Response time', message.responseTime]);

  const metadataBlock =
    includeMetadata && metaRows.length
      ? `<table class="meta">
  ${metaRows
    .map(
      ([label, value]) =>
        `<tr><th scope="row">${esc(label)}</th><td>${esc(value)}</td></tr>`
    )
    .join('\n  ')}
</table>`
      : '';

  const sourcesBlock = sources.length
    ? `<section class="sources">
  <h2 class="sources-title">Sources</h2>
  <p class="sources-note">This answer drew on the pages below. They are listed as they were cited; SOHAM does not control their content.</p>
  <ol>
    ${sources
      .map(
        (source) =>
          `<li><a href="${esc(source.url)}">${esc(source.title)}</a><span class="source-url">${esc(
            source.url.replace(/^https?:\/\//, '').replace(/\/$/, '')
          )}</span></li>`
      )
      .join('\n    ')}
  </ol>
</section>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(pdfFileName(message))}</title>
<style>
  @page {
    size: A4;
    margin: 18mm 16mm 16mm;
  }

  * { box-sizing: border-box; }

  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }

  body {
    margin: 0;
    font-family: "Helvetica Neue", Helvetica, Arial, sans-serif;
    font-size: 10.5pt;
    line-height: 1.62;
    color: #16181d;
    background: #fff;
  }

  /* ── Masthead ─────────────────────────────────────────── */
  .masthead {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16pt;
    padding-bottom: 12pt;
    border-bottom: 2.5pt solid #16181d;
  }
  .brand { display: flex; align-items: center; gap: 9pt; }
  .brand-text { display: flex; flex-direction: column; }
  .brand-name {
    font-size: 17pt;
    font-weight: 800;
    letter-spacing: 0.16em;
    line-height: 1;
    color: #16181d;
  }
  .brand-tagline {
    margin-top: 3pt;
    font-size: 7.2pt;
    letter-spacing: 0.13em;
    text-transform: uppercase;
    color: #6b7280;
  }
  .masthead-right { text-align: right; }
  .doc-kind {
    font-size: 7.2pt;
    letter-spacing: 0.13em;
    text-transform: uppercase;
    color: #6b7280;
  }
  .doc-subject {
    margin-top: 3pt;
    font-size: 10pt;
    font-weight: 600;
    color: #16181d;
    max-width: 68mm;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* ── Metadata ─────────────────────────────────────────── */
  table.meta {
    width: 100%;
    margin: 14pt 0 4pt;
    border-collapse: collapse;
    font-size: 8.6pt;
    background: #f7f8fa;
    border: 0.5pt solid #e3e5ea;
    border-radius: 3pt;
  }
  table.meta th, table.meta td {
    padding: 4.6pt 8pt;
    text-align: left;
    vertical-align: top;
    border-bottom: 0.5pt solid #e9ebef;
  }
  table.meta tr:last-child th, table.meta tr:last-child td { border-bottom: none; }
  table.meta th {
    width: 30mm;
    font-weight: 600;
    color: #4b5563;
    letter-spacing: 0.02em;
  }
  table.meta td { color: #16181d; }

  /* ── Body ─────────────────────────────────────────────── */
  .content { margin-top: 16pt; }

  .content h1, .content h2, .content h3, .content h4, .content h5 {
    margin: 16pt 0 6pt;
    line-height: 1.25;
    color: #16181d;
    page-break-after: avoid;
    break-after: avoid;
  }
  .content h1 { font-size: 16pt; font-weight: 700; }
  .content h2 { font-size: 13.2pt; font-weight: 700; }
  .content h3 { font-size: 11.4pt; font-weight: 700; }
  .content h4, .content h5 { font-size: 10.4pt; font-weight: 700; color: #374151; }

  .content p { margin: 0 0 8pt; orphans: 3; widows: 3; }

  .content ul, .content ol { margin: 0 0 9pt; padding-left: 16pt; }
  .content li { margin-bottom: 3pt; }
  .content li > ul, .content li > ol { margin-top: 3pt; margin-bottom: 0; }

  .content strong { font-weight: 700; }
  .content del { color: #6b7280; }

  .content blockquote {
    margin: 9pt 0;
    padding: 7pt 10pt;
    border-left: 2.5pt solid #d1d5db;
    color: #374151;
    background: #fafafa;
    page-break-inside: avoid;
  }
  .content blockquote p:last-child { margin-bottom: 0; }

  .content hr {
    margin: 14pt 0;
    border: none;
    border-top: 0.5pt solid #e3e5ea;
  }

  /* Inline code */
  .content code {
    font-family: "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace;
    font-size: 8.8pt;
    padding: 1pt 3.5pt;
    background: #f1f2f5;
    border: 0.5pt solid #e3e5ea;
    border-radius: 2pt;
    color: #b02a5b;
    word-break: break-word;
  }

  /* Fenced code — dark, but only as much as prints cleanly */
  .code-block {
    margin: 9pt 0 10pt;
    border: 0.5pt solid #d8dbe1;
    border-radius: 3pt;
    overflow: hidden;
    page-break-inside: avoid;
  }
  .code-lang {
    display: block;
    padding: 3pt 7pt;
    background: #eceef2;
    border-bottom: 0.5pt solid #d8dbe1;
    font-family: "SFMono-Regular", Menlo, Consolas, monospace;
    font-size: 7.2pt;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: #4b5563;
  }
  .code-block pre {
    margin: 0;
    padding: 8pt 9pt;
    background: #fbfbfc;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .code-block pre code {
    padding: 0;
    border: none;
    background: none;
    font-size: 8.6pt;
    line-height: 1.5;
    color: #16181d;
  }

  .content a { color: #1d4ed8; text-decoration: underline; text-underline-offset: 1.5pt; }

  /* Tables, including GFM tables from replies */
  .content table {
    width: 100%;
    margin: 9pt 0 11pt;
    border-collapse: collapse;
    font-size: 9pt;
    page-break-inside: avoid;
  }
  .content th, .content td {
    padding: 4.5pt 7pt;
    text-align: left;
    vertical-align: top;
    border: 0.5pt solid #e3e5ea;
  }
  .content thead th {
    background: #f2f3f6;
    font-weight: 700;
    color: #16181d;
  }
  .content tbody tr:nth-child(even) { background: #fafbfc; }

  /* ── Sources ──────────────────────────────────────────── */
  .sources {
    margin-top: 18pt;
    padding-top: 11pt;
    border-top: 0.5pt solid #e3e5ea;
  }
  .sources-title {
    margin: 0;
    font-size: 8.2pt;
    font-weight: 700;
    letter-spacing: 0.13em;
    text-transform: uppercase;
    color: #4b5563;
  }
  .sources-note { margin: 5pt 0 8pt; font-size: 8.4pt; color: #6b7280; }
  .sources ol { margin: 0; padding-left: 15pt; font-size: 9pt; }
  .sources li { margin-bottom: 5pt; word-break: break-word; }
  .sources a { color: #1d4ed8; text-decoration: none; }
  .source-url {
    display: block;
    margin-top: 1pt;
    font-size: 8pt;
    color: #9ca3af;
  }

  /* ── Footer ───────────────────────────────────────────── */
  .colophon {
    margin-top: 20pt;
    padding-top: 9pt;
    border-top: 0.5pt solid #e3e5ea;
    display: flex;
    justify-content: space-between;
    gap: 10pt;
    font-size: 7.8pt;
    color: #6b7280;
  }
  .colophon a { color: #6b7280; text-decoration: none; }

  @media print {
    .content a, .sources a { color: #1d4ed8; }
    /* Keep a cited link readable on paper, where hrefs are invisible. */
    .sources a::after { content: " (" attr(href) ")"; font-size: 7pt; color: #9ca3af; }
    .sources a { color: #374151; }
  }
</style>
</head>
<body>
  ${
    includeBranding
      ? `<header class="masthead">
    <div class="brand">
      ${sohamMark(34)}
      <div class="brand-text">
        <span class="brand-name">SOHAM</span>
        <span class="brand-tagline">Self Organising Hyper Adaptive Machine</span>
      </div>
    </div>
    <div class="masthead-right">
      <div class="doc-kind">Exported reply</div>
      ${timestamp ? `<div class="doc-subject">${esc(timestamp)}</div>` : ''}
    </div>
  </header>`
      : ''
  }

  ${metadataBlock}

  <div class="content">
    ${content}
  </div>

  ${sourcesBlock}

  ${
    includeBranding
      ? `<footer class="colophon">
    <span>Generated with SOHAM by CODEEX-AI</span>
    <a href="${SITE_URL}">${SITE_URL.replace('https://', '')}</a>
  </footer>`
      : ''
  }
</body>
</html>`;
}

/**
 * Open the browser's print dialog with the document loaded.
 *
 * The iframe is removed after `afterprint` rather than on a timer: a slow print
 * dialog (a large document, a slow machine) outlives any fixed delay, and
 * removing the iframe mid-preview cancels the print.
 */
export async function exportMessageToPDF(options: PDFExportOptions): Promise<void> {
  const { message, includeMetadata = true, includeBranding = true } = options;

  if (typeof document === 'undefined') {
    throw new Error('PDF export needs a browser');
  }

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.setAttribute('title', 'SOHAM PDF export');
  // Kept in the layout but out of sight: `display:none` stops some browsers
  // from printing the frame at all.
  iframe.style.cssText =
    'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';

  document.body.appendChild(iframe);

  const cleanup = () => {
    if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
  };

  try {
    const doc = iframe.contentDocument;
    const win = iframe.contentWindow;
    if (!doc || !win) throw new Error('The browser blocked the print frame');

    doc.open();
    doc.write(buildHTML(message, includeMetadata, includeBranding));
    doc.close();

    // Give the layout engine a frame to apply the stylesheet before printing;
    // printing an unstyled document is worse than a short wait.
    await new Promise<void>((resolve) => {
      const done = () => resolve();
      if (doc.readyState === 'complete') {
        requestAnimationFrame(done);
      } else {
        iframe.addEventListener('load', done, { once: true });
        // Belt and braces: a document written synchronously may already be
        // complete, in which case `load` has fired and will not fire again.
        setTimeout(done, 400);
      }
    });

    try {
      doc.title = pdfFileName(message);
    } catch {
      /* title is a nicety — Chrome uses it for the default save name */
    }

    win.addEventListener('afterprint', cleanup, { once: true });
    win.focus();
    win.print();

    // Some browsers never fire `afterprint` (or fire it on the parent).
    setTimeout(cleanup, 60_000);
  } catch (error) {
    cleanup();
    throw error;
  }
}

/**
 * Download the same document as a standalone HTML file.
 *
 * Kept as a fallback for browsers where the print frame is blocked, and useful
 * on its own: the file is self-contained, so it opens and prints anywhere.
 */
export function downloadMessageAsPDF(message: Message): void {
  const html = buildHTML(message, true, true);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = `${pdfFileName(message)}.html`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
