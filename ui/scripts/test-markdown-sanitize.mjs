#!/usr/bin/env node
/**
 * Guards the chat's Markdown pipeline.
 * ─────────────────────────────────────────────────────────────────────────────
 * Chat replies go through `rehype-raw`, which turns HTML written by a model
 * into real elements. Before `rehype-sanitize` was added, a reply containing
 * `<script>` produced a live script tag in the server-rendered page:
 *
 *     DANGEROUS  <p>Sure! <script>alert(document.cookie)</script> Here...</p>
 *
 * This script renders the same plugin chain the chat uses and asserts two things
 * that pull in opposite directions:
 *
 *   • the dangerous tags and URL schemes are gone, and
 *   • the formatting the product depends on — tables, task lists, code fences,
 *     KaTeX — is still there.
 *
 * The second half matters as much as the first. A sanitizer that silently
 * deletes formulas or tables would "pass" a security review and wreck the
 * product, which is exactly what happened on the first attempt here: the
 * default class-name rules dropped `math-inline`, and every formula rendered as
 * raw LaTeX.
 *
 * Run through vite-node (`npm run test:markdown`), not plain `node`. This script
 * imports the real `.ts` modules the chat uses, and type stripping only became
 * default in Node 22. CI and Netlify both run Node 20, where a bare `node` run
 * fails with ERR_UNKNOWN_FILE_EXTENSION — which is how this script first broke
 * in CI while passing locally on Node 22. vite-node compiles as it loads, so the
 * guard runs on every supported Node version and still tests the shipping code
 * rather than a copy of it.
 *
 *   npm run test:markdown
 *   npx vite-node scripts/test-markdown-sanitize.mjs
 */
import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkBreaks from 'remark-breaks';
import remarkRehype from 'remark-rehype';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import {toJsxRuntime} from 'hast-util-to-jsx-runtime';
import * as prod from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';

import {rehypeMath} from '../src/lib/markdown-math.ts';
import {chatSanitizeSchema} from '../src/lib/markdown-sanitize.ts';

/**
 * The same order as src/components/chat/chat-message.tsx.
 *
 * rehype-raw must come before the sanitizer (it expands HTML into nodes for the
 * sanitizer to judge), and rehypeMath after it (it emits the formula element the
 * schema then permits).
 */
const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkBreaks)
  .use(remarkRehype, {allowDangerousHtml: true})
  .use(rehypeRaw)
  .use(rehypeSanitize, chatSanitizeSchema)
  .use(rehypeMath);

const render = async (markdown) => {
  const tree = await processor.run(processor.parse(markdown));
  return renderToStaticMarkup(toJsxRuntime(tree, {...prod}));
};

const nodesOf = async (markdown) => {
  const tree = await processor.run(processor.parse(markdown));
  const flat = [];
  (function walk(node) {
    flat.push(node);
    (node.children ?? []).forEach(walk);
  })(tree);
  return flat.filter(node => node.type === 'element');
};

let failures = 0;

const expect = async (label, markdown, pattern, shouldMatch) => {
  const html = await render(markdown);
  const ok = pattern.test(html) === shouldMatch;
  if (!ok) failures += 1;
  const verb = shouldMatch ? 'keeps' : 'strips';
  const got = html.replace(/<!--[\s\S]*?-->/g, '').trim().slice(0, 60) || '(empty)';
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(17)} ${verb.padEnd(7)} ${got}`);
};

console.log('── model-written HTML must not become markup ──');
await expect('script', '<script>alert(1)</script>', /<script/i, false);
await expect('iframe', '<iframe src="https://evil.test"></iframe>', /<iframe/i, false);
await expect('style', '<style>*{display:none}</style>', /<style/i, false);
await expect('form', '<form action="https://evil"></form>', /<form/i, false);
await expect('object', '<object data="x"></object>', /<object/i, false);
await expect('svg onload', '<svg onload="alert(1)"></svg>', /onload/i, false);
await expect('meta refresh', '<meta http-equiv="refresh" content="0">', /<meta/i, false);
await expect('img onerror', '<img src=x onerror="alert(1)">', /onerror/i, false);
await expect('javascript: href', '<a href="javascript:alert(1)">x</a>', /javascript:/i, false);
await expect('data: href', '<a href="data:text/html,<script>x</script>">y</a>', /data:text/i, false);
await expect('vbscript: href', '<a href="vbscript:msgbox(1)">z</a>', /vbscript:/i, false);

console.log('\n── the product must still render ──');
await expect('heading', '# Title', /<h1>/, true);
await expect('bold + del', '**b** ~~s~~', /<del>/, true);
await expect('table', '| a | b |\n| - | - |\n| 1 | 2 |', /<table>/, true);
await expect('task list', '- [x] d\n- [ ] t', /checkbox/, true);
await expect('code fence', '```js\nconst x = 1;\n```', /language-js/, true);
await expect('inline br', 'one<br>two', /<br\/?>/, true);
await expect('sub / sup', 'H<sub>2</sub>O x<sup>2</sup>', /<sub>/, true);
await expect('kbd', '<kbd>Ctrl</kbd>', /<kbd>/, true);
await expect('details', '<details><summary>s</summary>b</details>', /<details>/, true);
await expect('https link', '[l](https://example.com)', /href="https:\/\/example\.com"/, true);
await expect('mailto link', '[m](mailto:a@b.c)', /href="mailto:a@b.c"/, true);

console.log('\n── formulas ──');
for (const [label, markdown, display] of [
  ['inline $…$', 'Inline $x^2$ done', 'inline'],
  ['fenced math', '```math\nE = mc^2\n```', 'block'],
]) {
  const elements = await nodesOf(markdown);
  const formulas = elements.filter(node => node.tagName === 'soham-math');
  const ok =
    formulas.length === 1 &&
    formulas[0].properties?.display === display &&
    /class="katex/.test(String(formulas[0].properties?.html));
  if (!ok) failures += 1;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(17)} ${formulas.length} node(s), display=${
      formulas[0]?.properties?.display ?? 'n/a'
    }, katex=${/class="katex/.test(String(formulas[0]?.properties?.html))}`,
  );
}

// A formula-shaped string inside an ordinary fence must stay literal code.
{
  const elements = await nodesOf('```\n$x$\n```');
  const code = elements.find(node => node.tagName === 'code');
  const ok = Boolean(code) && !/class="katex/.test(String(code.properties?.html ?? ''));
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${'fence is literal'.padEnd(17)} code block untouched`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
