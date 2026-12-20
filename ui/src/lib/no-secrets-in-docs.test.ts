/**
 * No real credentials in committed examples, docs, or workflows.
 *
 * This file exists because of a real mistake: a project's Firebase values were
 * pasted into `ui/.env.local.example` and `ui/docs/FIREBASE_ENV.md` "so the
 * config would be copy-pasteable". This repository is public, so that is
 * irrevocable the moment it is pushed — the values stay in the history and in
 * the pull request's diff even after the file is cleaned, and cleaning it is
 * exactly what makes the leak easy to forget.
 *
 * The rule these tests enforce is simple: **examples carry placeholders, values
 * live in the dashboard.** A Firebase browser `apiKey` is not a credential in
 * the strict sense (it ships in the JS bundle), but a repository is the wrong
 * place for it all the same, and the same file could one day hold something
 * that is a credential.
 *
 * Scope is deliberate: the files a reader copies from, plus the docs. Source
 * code is not scanned, so a real key in an import would not be caught here —
 * that belongs to the deployment checks, not to a unit test about templates.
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
    // 1:180880740597:web:173b246eb8b8e773b7f5bc — project-number:platform:hash.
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
    // header.payload.signature, the form an ID token takes in a paste.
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

/** The files a reader copies from, plus the docs that describe them. */
function scannedFiles(): string[] {
  const files = [join(ROOT, '.env.local.example'), join(ROOT, '..', 'server', 'env.example')];

  const walk = (dir: string) => {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return; // a docs folder that does not exist is not a failure
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(md|example|yml|yaml|json)$/.test(entry)) files.push(full);
    }
  };

  walk(join(ROOT, 'docs'));
  walk(join(ROOT, '..', '.github', 'workflows'));

  return files;
}

describe('no real credentials in committed examples and docs', () => {
  it('recognises the shapes it is meant to catch', () => {
    /*
     * The detector is tested before the files are: a pattern that never fires
     * would make every other assertion in this file pass for the wrong reason.
     */
    expect(findSecrets('NEXT_PUBLIC_FIREBASE_API_KEY=AIzaSyD1SBGxcHy_UM7NktX1eUTkBExVhZLlCJM')).toHaveLength(1);
    expect(findSecrets('appId: 1:180880740597:web:173b246eb8b8e773b7f5bc')).toHaveLength(1);
    expect(findSecrets('-----BEGIN PRIVATE KEY-----')).toHaveLength(1);
    expect(findSecrets('OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwxyz012345')).toHaveLength(1);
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
