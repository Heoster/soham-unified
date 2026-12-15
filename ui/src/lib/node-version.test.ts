/**
 * One Node major, four files, no drift.
 *
 * ── Why this exists ──────────────────────────────────────────────────────────
 *
 * The Node version of this project is declared in four places, and each is read
 * by a different machine:
 *
 *   package.json  engines.node   → Vercel. It OVERRIDES the dashboard setting.
 *   .nvmrc                       → nvm / fnm / Netlify
 *   netlify.toml  NODE_VERSION   → Netlify's build image
 *   ci.yml        node-version   → GitHub Actions
 *
 * They disagreed: CI and Netlify ran 22, `engines` said `>=20` (so any major
 * satisfied it, and Vercel was free to pick), and @types/node described 20. A
 * green CI run therefore proved nothing about the runtime that actually served
 * traffic — the exact way a runtime upgrade turns into a production surprise.
 *
 * It also matters more than it looks on Vercel specifically: `engines.node`
 * takes precedence over the dashboard dropdown. Editing the dashboard alone
 * logs "Due to engines.node in your package.json, the Node.js Version defined in
 * your Project Settings will not apply" and does nothing. This test is the
 * reminder of that.
 */

import {describe, expect, it} from 'vitest';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const root = join(__dirname, '..', '..');

function read(path: string): string {
  return readFileSync(join(root, path), 'utf8');
}

/** `26.x`, `^26.0.0` and `>=26` all mean major 26. */
function majorFromRange(range: string): number | null {
  const match = /(\d+)\.x|[\^~]?(\d+)\.\d+\.\d+|>=\s*(\d+)/.exec(range.trim());
  if (!match) return null;
  return Number(match[1] ?? match[2] ?? match[3]);
}

const engines = (JSON.parse(read('package.json')) as {engines?: {node?: string}}).engines?.node ?? '';
const expected = majorFromRange(engines);
const nvmrc = read('.nvmrc').trim();
const netlify = /NODE_VERSION\s*=\s*"(\d+)"/.exec(read('netlify.toml'))?.[1] ?? '';
const ciMajors = [...read('.github/workflows/ci.yml').matchAll(/node-version:\s*(\d+)/g)].map(
  m => m[1],
);
const typesNode = (
  JSON.parse(read('package.json')) as {devDependencies?: Record<string, string>}
).devDependencies?.['@types/node'] ?? '';

describe('Node version pins', () => {
  it('declares a concrete major in engines, not an open range', () => {
    // `>=20` is satisfied by 26, 30, and anything else — Vercel reads this field
    // in preference to the dashboard, so an open range hands it the choice.
    expect(engines).toMatch(/^\d+\.x$/);
    expect(expected).not.toBeNull();
  });

  it('has .nvmrc on the same major as engines', () => {
    expect(Number(nvmrc)).toBe(expected);
  });

  it('has netlify.toml on the same major as engines', () => {
    expect(Number(netlify)).toBe(expected);
  });

  it('has every CI job on the same major as engines', () => {
    expect(ciMajors.length).toBeGreaterThan(0);
    for (const major of ciMajors) expect(Number(major)).toBe(expected);
  });

  it('has @types/node on the same major as the runtime', () => {
    // Types describing an older runtime hide APIs that do exist and permit ones
    // that no longer do. They are a claim about the environment, so they follow
    // it.
    expect(majorFromRange(typesNode)).toBe(expected);
  });
});
