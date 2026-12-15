/**
 * How much raw HTML an AI reply is allowed to contain.
 * ─────────────────────────────────────────────────────────────────────────────
 * Chat replies are Markdown, but the renderer runs `rehype-raw` so a reply can
 * carry the small set of inline HTML people actually use — `<br>`, `<sub>`,
 * `<kbd>`. Without a sanitizer that same door lets a model write
 *
 *     <script>alert(document.cookie)</script>
 *     <iframe src="https://evil.test"></iframe>
 *     <a href="javascript:alert(1)">click</a>
 *
 * and, because the chat page is server-rendered, the first one is emitted into
 * the HTML the browser parses — a genuine script execution, not a React
 * curiosity. (Strings assigned to `on*` props are ignored by React, so
 * `<img onerror>` is inert; `<script>`, `<iframe>` and `javascript:` URLs are
 * not, and were all live before this file existed.)
 *
 * Two rules govern the schema:
 *
 *   1. **Deny by default.** Anything not listed is dropped, so a tag that is
 *      dangerous today and not thought of here is still safe. This is the
 *      opposite of a blocklist, which fails open on the next new element.
 *   2. **Keep what the product renders.** Headings, tables, task lists, code,
 *      KaTeX (which arrives as its own tag, see markdown-math.ts), and the
 *      inline-HTML vocabulary above.
 *
 * `class` is allowed because syntax highlighting and KaTeX attach styles that
 * way. It cannot carry script: CSS in this app does not use `attr()`, and the
 * page is not in a position to be restyled into an attack by a class name.
 */

import {defaultSchema} from 'rehype-sanitize';
import type {Options as SanitizeOptions} from 'rehype-sanitize';

/**
 * The custom element `rehypeMath` emits for a typeset formula, and the two
 * attributes it carries (see lib/markdown-math.ts). Miss this and every formula
 * in every reply silently disappears.
 *
 * The `html` attribute looks alarming — it holds KaTeX's markup and is injected
 * with dangerouslySetInnerHTML — but the value is produced by KaTeX itself, not
 * by the model: `typesetMath` renders with `trust: false`, so `\href`
 * / `\includegraphics` / `\htmlData` cannot emit URLs or attributes. Checked
 * directly against the installed KaTeX: a `\href{javascript:…}` formula leaves
 * the scheme only inside `<annotation>`, as inert text, never in an attribute.
 *
 * rehype-sanitize cannot inspect that string, so this is the one place where
 * the safety argument is "the value is generated, not parsed". If `rehypeMath`
 * ever starts passing author-controlled markup through, this must change.
 */
const MATH_TAG = 'soham-math';
const MATH_ATTRIBUTES = ['display', 'html'];

const tags = [
  // Inline HTML a model reasonably writes.
  'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'del', 'dfn', 'em', 'i',
  'ins', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'strong', 'sub', 'sup',
  'time', 'u', 'var', 'wbr',
  // Structure.
  'blockquote', 'div', 'hr', 'p', 'span',
  // Headings and lists.
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'dl', 'dt', 'dd', 'li', 'ol', 'ul',
  // Tables (remark-gfm).
  'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'col',
  // Links and images. `img` is here because chat-message.tsx routes it through
  // GeneratedImage, which validates the URL itself.
  'a', 'img', 'figure', 'figcaption',
  // Code blocks.
  'pre',
  // Task lists (remark-gfm renders these as <input type="checkbox" disabled>).
  'input',
  // Details/summary: harmless and occasionally useful for long answers.
  'details', 'summary',
  // Maths — see MATH_TAG above.
  MATH_TAG,
];

/**
 * Attributes per tag. The default schema's list is reused where it exists, then
 * extended; `*` applies to every tag.
 */
const attributes: NonNullable<SanitizeOptions['attributes']> = {
  ...defaultSchema.attributes,
  '*': [
    ...(defaultSchema.attributes?.['*'] ?? []),
    // Layout and syntax-highlighting classes, and the ids KaTeX/remark use for
    // heading anchors.
    'className',
    'id',
    // RTL/LTR overrides in model output.
    'dir',
  ],
  a: [...(defaultSchema.attributes?.a ?? []), 'target', 'rel', 'href', 'title'],
  img: ['src', 'alt', 'title', 'width', 'height', 'loading'],
  input: ['type', 'checked', 'disabled'],
  td: [...(defaultSchema.attributes?.td ?? []), 'align', 'colSpan', 'rowSpan'],
  th: [...(defaultSchema.attributes?.th ?? []), 'align', 'colSpan', 'rowSpan', 'scope'],
  /*
   * A bare 'className' string allows any value, which is what these need: a
   * code block carries `language-js` or, for a formula, `language-math
   * math-inline`. Restricting to a list — including copying the default's
   * `['className', {}]` tuple — keeps only the names it enumerates and silently
   * drops the rest. That is precisely how inline maths disappeared in testing.
   */
  code: ['className'],
  span: ['className'],
  div: ['className'],
  // The formula element: display:'block'|'inline', plus KaTeX's generated HTML.
  [MATH_TAG]: MATH_ATTRIBUTES,
};

/**
 * URL schemes permitted on links and images.
 *
 * `javascript:` and `data:` are absent on purpose. `mailto:`/`tel:` stay
 * because a reply may hand over a real contact; `http(s)` is what every link
 * uses.
 */
const protocols: SanitizeOptions['protocols'] = {
  href: ['http', 'https', 'mailto', 'tel'],
  src: ['http', 'https'],
};

export const chatSanitizeSchema: SanitizeOptions = {
  ...defaultSchema,
  tagNames: [...new Set([...(defaultSchema.tagNames ?? []), ...tags])],
  attributes,
  protocols,
  // clobber: strip `id`/`name` values that collide with DOM globals, which is
  // the default and is what we want — a reply must not be able to overwrite
  // `document.body` by rendering an element with id="body".
  clobber: defaultSchema.clobber,
  /*
   * Classes are allowed by name in `attributes` above, not filtered here.
   *
   * Inheriting the default schema's class rules cost an afternoon: remark-math
   * marks an inline formula `class="language-math math-inline"`, the default
   * keeps only enumerated names, `math-inline` was dropped, and `rehypeMath` —
   * which keys on that class — then rendered raw LaTeX instead of a formula.
   *
   * Nothing worth blocking here is a class. Every real hazard is a tag or a URL
   * scheme, and `tagNames` and `protocols` handle both. A class name cannot
   * execute: this app's CSS never reads `attr()` or a `url()` from a class, so
   * the worst a model can do is style its own reply.
   */
  // Keep the tag when its content is disallowed? No: dropping the tag but
  // keeping escaped text is the safer of the two, and matches react-markdown's
  // behaviour for unknown HTML.
  strip: [...(defaultSchema.strip ?? []), 'script', 'style', 'iframe', 'object', 'embed', 'form', 'link', 'meta'],
};
