/**
 * No real credentials in committed examples, docs, or workflows.
 *
 * This file exists because of a real mistake, made twice: a project's Firebase
 * values were pasted into `ui/.env.local.example` and a docs page "so the config
 * would be copy-pasteable", and then — while writing the guard that was supposed
 * to prevent exactly that — the same live key was used as the *sample* in this
 * file's own first test. Both went to a public repository before anyone noticed.
 *
 * Hence two rules this file obeys about itself:
 *
 *   1. every sample is assembled at runtime, so this source file never contains
 *      a literal that the scanner would flag (a guard that has to exempt itself
 *      is a guard that would miss the next paste, which would probably land in
 *      the guard);
 *   2. `src/` is scanned along with the docs and the examples, for the same
 *      reason.
 *
 * Scope is still deliberate: what ships in templates and prose is what a reader
 * copies, so that is what is checked. A key hard-coded into application logic
 * would be caught in review, not here.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Shapes worth refusing, with the reason each one is here.
 *
 * Kept narrow on purpose: a broad pattern that matches placeholders trains
 * people to add `eslint-disable`-style escapes, and then it protects nothing.
 */
const PATTERNS: Array<{ name: string; re: RegExp; why: string }> = [
  {
    name: 'Google API key',
    // 39 characters: `AIza` + 35.
    re: /\bAIza[0-9A-Za-z_-]{35}\b/,
    why: 'a live Google/Firebase browser key',
  },
  {
    name: 'Firebase app id',
    // project-number:platform:hash.
    re: /\b\d{10,13}:(?:web|android|ios):[0-9a-f]{16,}\b/,
    why: 'identifies the project to Identity Toolkit alongside the key',
  },
  {
    name: 'private key block',
    re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    why: 'a service-account key is a real credential, unlike a browser key',
  },
  {
    name: 'OpenAI-style secret',
    re: /\bsk-[A-Za-z0-9_-]{24,}\b/,
    why: 'a billable provider key',
  },
  {
    name: 'JSON Web Token',
    // header.payload.signature, the form an ID token takes when someone pastes
    // one into a bug report.
    re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./,
    why: 'a signed token — whoever holds it is the user until it expires',
  },
];

/**
 * Whether a match is obviously a dummy.
 *
 * `1:123456789012:web:abcdef123456` and `1:000000000000:web:000…` are the
 * placeholders that already live in this repo's docs and CI workflow. Flagging
 * them would make the test cry wolf on every run, and a guard that is routinely
 * ignored is worse than none: it teaches people to skip exactly the message that
 * matters.
 */
function looksFake(value: string): boolean {
  const projectNumber = value.match(/^(\d+):/)?.[1] ?? '';
  const allSameDigit = /^(\d)\1+$/.test(projectNumber);
  const sequential = /^1234567890/.test(projectNumber);
  const emptyHash = /:(?:web|android|ios):0+$/.test(value);
  return allSameDigit || sequential || emptyHash;
}

/** Every secret-shaped string in a text, as `name: snippet` lines. */
export function findSecrets(text: string): string[] {
  const found: string[] = [];
  for (const { name, re } of PATTERNS) {
    const match = text.match(re);
    if (match && !looksFake(match[0])) {
      // Never reproduce the whole value in a test failure that CI will print.
      found.push(`${name}: ${match[0].slice(0, 6)}…`);
    }
  }
  return found;
}

const ROOT = process.cwd(); // `ui/`

/** Sample values, assembled at runtime — see the note at the top of this file. */
const SAMPLE = {
  googleKey: ['AIza', 'Sy', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q'].join(''),
  firebaseAppId: ['1:', '481516234200', ':web:', '0123456789abcdef0123'].join(''),
  privateKey: ['-----BEGIN ', 'PRIVATE KEY-----'].join(''),
  openAiKey: ['sk-', 'abcdefghijklmnopqrstuvwxyz012345'].join(''),
  jwt: ['eyJ', 'hbGciOiJSUzI1NiJ9', '.eyJ', 'zdWIiOiIxMjM0In0', '.c2lnbmF0dXJl'].join(''),
};

/**
 * The files a reader copies from, the docs that describe them, the CI workflows
 * that carry dummy values, and the source itself.
 */
function scannedFiles(): string[] {
  const files = [join(ROOT, '.env.local.example'), join(ROOT, '..', 'server', 'env.example')];

  const walk = (dir: string, pattern: RegExp) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return; // a folder that does not exist is not a failure
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full, pattern);
      else if (pattern.test(entry)) files.push(full);
    }
  };

  walk(join(ROOT, 'docs'), /\.(md|example|yml|yaml|json)$/);
  walk(join(ROOT, '..', '.github', 'workflows'), /\.(yml|yaml)$/);
  walk(join(ROOT, 'src'), /\.(ts|tsx|md|json)$/);

  return files;
}

describe('no real credentials in committed examples, docs, or source', () => {
  it('recognises the shapes it is meant to catch', () => {
    /*
     * The detector is tested before the files are: a pattern that never fires
     * would make every other assertion in this file pass for the wrong reason.
     */
    expect(findSecrets(`NEXT_PUBLIC_FIREBASE_API_KEY=${SAMPLE.googleKey}`)).toHaveLength(1);
    expect(findSecrets(`appId: ${SAMPLE.firebaseAppId}`)).toHaveLength(1);
    expect(findSecrets(SAMPLE.privateKey)).toHaveLength(1);
    expect(findSecrets(`OPENAI_API_KEY=${SAMPLE.openAiKey}`)).toHaveLength(1);
    expect(findSecrets(`X-User-Token: ${SAMPLE.jwt}`)).toHaveLength(1);
  });

  it('leaves placeholders and dummy values alone', () => {
    const harmless = [
      'NEXT_PUBLIC_FIREBASE_API_KEY=',
      'NEXT_PUBLIC_FIREBASE_API_KEY=<apiKey>',
      'NEXT_PUBLIC_FIREBASE_API_KEY: AIzaSyCI-placeholder-not-a-real-key',
      'GOOGLE_API_KEY=AIzaSy_your_actual_key_here',
      'NEXT_PUBLIC_FIREBASE_PROJECT_ID=your_project_id',
      'NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID=G-XXXXXXXXXX',
      // Already in this repo's docs and CI: a sequential number and an empty hash.
      'NEXT_PUBLIC_FIREBASE_APP_ID=1:123456789012:web:abcdef123456',
      'NEXT_PUBLIC_FIREBASE_APP_ID=1:000000000000:web:0000000000000000000000',
    ].join('\n');

    expect(findSecrets(harmless)).toEqual([]);
  });

  it('never carries a sample that is a live value', () => {
    /*
     * The second half of the mistake: a sample is still a leak. Anything that
     * looks real in this file would be copied out of it, so every sample is
     * built from pieces at runtime and none of them may appear as one literal.
     */
    const self = readFileSync(join(ROOT, 'src', 'lib', 'no-secrets-in-docs.test.ts'), 'utf8');

    expect(findSecrets(self)).toEqual([]);
    expect(self).not.toMatch(/AIzaSy[A-Za-z0-9_-]{30,}/);
  });

  it('finds nothing in the files that ship in this repository', () => {
    const offenders: string[] = [];

    for (const file of scannedFiles()) {
      let text: string;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      for (const hit of findSecrets(text)) {
        offenders.push(`${relative(ROOT, file)} → ${hit}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
