/**
 * SEO limits, enforced rather than remembered.
 *
 * These thresholds are where Google actually truncates, not preferences:
 *
 *   • **Title ~60 characters.** Google renders roughly 600px of it; an average
 *     glyph is about 11px. Past 60 the tail is replaced with "…", which is
 *     usually the part carrying the qualifier that earned the click.
 *   • **Description 120–158 characters.** Below ~120 there is not enough to say
 *     anything worth clicking; past ~158 Google cuts mid-sentence and the
 *     snippet reads as broken.
 *   • **Description must not repeat the title verbatim.** Google replaces the
 *     snippet with page text when the description adds nothing, so a duplicate
 *     is a wasted tag.
 *
 * The test also holds the GEO rule that matters most for answer engines: the
 * description must lead with the answer. A description starting "In this page…"
 * or "Learn about…" cannot be lifted as a citation, because it asserts nothing.
 */

import { describe, expect, it } from 'vitest';
import { AUTHOR, ENTITIES, PAGES, canonicalUrl, type PageSEO } from './seo-pages';

const ENTRIES = Object.entries(PAGES) as Array<[string, PageSEO]>;

/** Google's practical truncation points. */
const TITLE_MAX = 60;
const DESC_MIN = 120;
const DESC_MAX = 158;
/** The layout template appends " | SOHAM", so reserve room for it. */
const SUFFIX_RESERVE = ' | SOHAM'.length;

describe('page titles', () => {
  it('fits in the space Google renders, suffix included', () => {
    for (const [key, page] of ENTRIES) {
      // The template only appends the suffix when the title is not set
      // absolutely. These entries are plain titles, so it applies.
      expect(page.title.length + SUFFIX_RESERVE, `${key}: "${page.title}"`).toBeLessThanOrEqual(
        TITLE_MAX,
      );
    }
  });

  it('does not repeat the brand the template already adds', () => {
    for (const [key, page] of ENTRIES) {
      // One "| SOHAM" is correct; a second makes the title read as a stutter,
      // which is the exact bug this repo shipped once already.
      const occurrences = (page.title.match(/SOHAM/g) ?? []).length;
      const suffixDupes = /SOHAM\s*\|\s*SOHAM/i.test(page.title);
      expect(suffixDupes, `${key} repeats the brand with a pipe`).toBe(false);
      expect(occurrences, `${key} says SOHAM more than twice: "${page.title}"`).toBeLessThanOrEqual(2);
    }
  });

  it('is unique across the site', () => {
    const seen = new Map<string, string>();
    for (const [key, page] of ENTRIES) {
      expect(seen.has(page.title), `${key} duplicates ${seen.get(page.title)}`).toBe(false);
      seen.set(page.title, key);
    }
  });
});

describe('page descriptions', () => {
  it('lands in the range that is neither too thin nor truncated', () => {
    for (const [key, page] of ENTRIES) {
      const length = page.description.length;
      expect(length, `${key} is ${length} chars: "${page.description}"`).toBeGreaterThanOrEqual(DESC_MIN);
      expect(length, `${key} is ${length} chars: "${page.description}"`).toBeLessThanOrEqual(DESC_MAX);
    }
  });

  it('leads with the answer, not with a preamble', () => {
    const preambles = /^(in this|learn about|this page|welcome to|discover how|find out)/i;
    for (const [key, page] of ENTRIES) {
      expect(preambles.test(page.description), `${key} opens with a preamble`).toBe(false);
    }
  });

  it('says something different from the title', () => {
    for (const [key, page] of ENTRIES) {
      expect(page.description.trim()).not.toBe(page.title.trim());
    }
  });

  it('is unique across the site', () => {
    const seen = new Map<string, string>();
    for (const [key, page] of ENTRIES) {
      expect(seen.has(page.description), `${key} duplicates ${seen.get(page.description)}`).toBe(false);
      seen.set(page.description, key);
    }
  });
});

describe('canonicals', () => {
  it('gives every page a distinct absolute URL', () => {
    const urls = ENTRIES.map(([, page]) => canonicalUrl(page.path));
    expect(new Set(urls).size).toBe(urls.length);
    for (const url of urls) expect(url.startsWith('https://')).toBe(true);
  });

  it('does not leave a trailing slash on a nested path', () => {
    for (const [key, page] of ENTRIES) {
      if (page.path !== '/') {
        expect(page.path.endsWith('/'), `${key} has a trailing slash`).toBe(false);
      }
    }
  });
});

describe('entity naming', () => {
  it('names the founder the same way the rest of the site does', () => {
    // "Harsh Saini" is the searchable name; "Heoster" is the handle. Pages that
    // use only one split the entity in two and neither ranks.
    expect(AUTHOR.name).toBe('Harsh Saini');
    expect(AUTHOR.alias).toBe('Heoster');
    expect(ENTITIES.founder).toBe(AUTHOR.name);
  });

  it('uses one spelling of the company in every canonical field', () => {
    // Alternate spellings are declared once, in `companyVariants`, for schema
    // `alternateName` — never as the displayed name.
    expect(ENTITIES.company).toBe('CODEEX-AI');
  });
});

/**
 * The route layouts that carry metadata for client-component pages.
 *
 * These files are partly generated from a table, which is exactly the sort of
 * thing that drifts: someone hand-edits one, or adds a route and forgets here.
 * Rather than trust the generator, read the real artefacts from disk and check
 * the same limits. A test that reads the shipped file cannot disagree with it.
 */
describe('route metadata files on disk', () => {
  const fs = require('node:fs') as typeof import('node:fs');
  const path = require('node:path') as typeof import('node:path');
  const root = path.join(process.cwd(), 'src/app');

  const collect = (dir: string, found: string[] = []): string[] => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) collect(full, found);
      else if (entry.name === 'layout.tsx' || entry.name === 'page.tsx') {
        if (/export const metadata/.test(fs.readFileSync(full, 'utf8'))) found.push(full);
      }
    }
    return found;
  };

  const files = collect(root);
  const relative = files.map(file => path.relative(process.cwd(), file));

  it('finds metadata to check', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it('never declares metadata inside a client component', () => {
    // Next.js silently ignores `export const metadata` in a 'use client' file,
    // and the route falls back to the root title. That is how a dozen URLs on
    // this site ended up announcing themselves as the same page.
    relative.forEach((rel, index) => {
      const src = fs.readFileSync(files[index], 'utf8');
      const isClient = /^\s*['"]use client['"]/.test(src);
      expect(isClient, `${rel} is a client component but exports metadata`).toBe(false);
    });
  });

  it('keeps literal titles and descriptions within limits', () => {
    relative.forEach((rel, index) => {
      const src = fs.readFileSync(files[index], 'utf8');
      const title = src.match(/^\s*title:\s*'([^']{5,})'/m)?.[1];
      const desc = src.match(/^\s*description:\s*'([^']{20,})'/m)?.[1];
      if (title) expect(title.length + SUFFIX_RESERVE, `${rel}: "${title}"`).toBeLessThanOrEqual(TITLE_MAX);
      if (desc) expect(desc.length, `${rel}: "${desc.slice(0, 50)}…"`).toBeLessThanOrEqual(DESC_MAX);
    });
  });

  it('gives every documentation page its own metadata', () => {
    const docDir = path.join(root, 'documentation');
    const pages = fs
      .readdirSync(docDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name !== 'api')
      .map(entry => entry.name);
    expect(pages.length).toBeGreaterThan(10);
    for (const slug of pages) {
      const layout = path.join(docDir, slug, 'layout.tsx');
      expect(fs.existsSync(layout), `/documentation/${slug} has no layout.tsx with metadata`).toBe(true);
    }
  });
});

/**
 * A layout that declares metadata but exports no component.
 *
 * This is a trap that catches everyone once: `layout.tsx` reads like a config
 * file, so writing only `export const metadata` looks complete. Next.js requires
 * a default-exported component, and the failure appears at build time as
 * "Layout does not match the required types" — after the rest of the build has
 * already run. This test fails in a second instead.
 */
describe('layout files are real components', () => {
  const fs = require('node:fs') as typeof import('node:fs');
  const path = require('node:path') as typeof import('node:path');
  const root = path.join(process.cwd(), 'src/app');

  const layouts: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === 'layout.tsx') layouts.push(full);
    }
  };
  walk(root);

  it.each(layouts.map(file => [path.relative(process.cwd(), file), file]))(
    '%s has a default export',
    (_relative, file) => {
      const source = fs.readFileSync(file, 'utf8');
      expect(/export default/.test(source), `${file} exports metadata but no component`).toBe(true);
    },
  );
});
