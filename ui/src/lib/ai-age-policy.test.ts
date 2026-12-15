/**
 * The age policy, and the pages that must state it.
 *
 * Two kinds of check here:
 *
 *   1. **The legal facts.** India is the strict case: DPDP s.2(f) makes a child
 *      anyone under 18, and s.9 needs *verifiable* parental consent. If someone
 *      later "simplifies" this to 13 — which the site previously did — these
 *      tests fail rather than the change shipping quietly.
 *   2. **The coverage.** A rule stated on one page and contradicted on another is
 *      worse than no rule, because it is evidence that nobody is keeping track.
 *      These tests read the real files and assert that every page which should
 *      state the rule actually does.
 */

import { describe, expect, it } from 'vitest';
import { AGE_NOTICE, AGE_ONELINE, AGE_POLICY, AGE_POLICY_SUMMARY } from './ai-age-policy';
import { DEVELOPER_INFO } from './developer-info';

describe('the legal facts', () => {
  it('uses India\u2019s 18-year line, not COPPA\u2019s 13 or GDPR\u2019s 16', () => {
    // This is the whole point. A lower number here is a wrong statement of
    // Indian law, not a product decision — the site shipped "13 and over" once.
    expect(AGE_POLICY.minimumAge).toBe(18);
  });

  it('names the statute and the rule it comes from', () => {
    expect(AGE_POLICY.statute).toContain('Digital Personal Data Protection Act');
    expect(AGE_POLICY.statute).toContain('2023');
    expect(AGE_POLICY.rules).toContain('Rule 10');
  });

  it('quotes the Act\u2019s definition of a child', () => {
    expect(AGE_POLICY.childDefinition).toContain('eighteen');
  });

  it('is honest that consent verification is not implemented', () => {
    // The moment this flips to true without a real verification flow, the site
    // will start claiming a legal basis it does not have.
    expect(AGE_POLICY.parentalConsentAvailable).toBe(false);
    expect(AGE_NOTICE.enforcement).toMatch(/does not verify/i);
  });

  it('tells a minor what to do about it, not just that they are excluded', () => {
    expect(AGE_NOTICE.remedy.length).toBeGreaterThan(60);
    expect(AGE_NOTICE.remedy).toMatch(/delete|remove/i);
  });

  it('points at the address the rest of the site publishes', () => {
    // A remedy that sends people to an address nobody reads is not a remedy.
    expect(AGE_NOTICE.contactEmail).toBe(DEVELOPER_INFO.contact.email);
  });
});

describe('the published wording', () => {
  it('states the age in the summary, not just the full text', () => {
    expect(AGE_POLICY_SUMMARY).toContain('18');
    expect(AGE_ONELINE).toContain('18');
  });

  it('names the law rather than asserting a rule with no source', () => {
    expect(AGE_POLICY_SUMMARY).toContain('DPDP');
  });

  it('reads as a constraint on the service, not on the reader', () => {
    // "Children may not use SOHAM" blames the user. The accurate statement is
    // that this service cannot legally accept them yet.
    expect(AGE_POLICY_SUMMARY).not.toMatch(/children (may|must) not/i);
  });
});

describe('page coverage', () => {
  const fs = require('node:fs') as typeof import('node:fs');
  const path = require('node:path') as typeof import('node:path');

  const read = (relative: string) => fs.readFileSync(path.join(process.cwd(), relative), 'utf8');

  /** Files that must render the rule, and how to recognise that they do. */
  const required: Array<[string, RegExp]> = [
    ['src/app/terms/page.tsx', /AGE_POLICY\.minimumAge/],
    ['src/app/privacy/page.tsx', /AGE_POLICY\.minimumAge/],
    ['src/app/soham/page.tsx', /<AgeNotice/],
    ['src/app/about/page.tsx', /<AgeNotice/],
    ['src/components/landing/landing-page-shell.tsx', /<AgeNotice/],
    ['src/components/documentation/doc-layout.tsx', /<AgeNotice/],
    ['src/components/ads/consent-banner.tsx', /AGE_ONELINE/],
  ];

  it.each(required)('%s states the age rule', (file, pattern) => {
    const source = read(file);
    expect(pattern.test(source), `${file} does not state the age rule`).toBe(true);
  });

  it('does not leave a stale 13-year line anywhere', () => {
    // The exact wording that was wrong. Grepping the whole source tree is
    // deliberate: this sentence was copy-pasted into two policy pages.
    const offenders: string[] = [];
    /*
     * The policy module and this test both name the old thresholds on purpose —
     * one to explain why 13 is wrong for India, the other to detect it. Scanning
     * them would flag the documentation of the rule as a violation of it.
     */
    const allowed = ['ai-age-policy.ts', 'ai-age-policy.test.ts'];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.next') continue;
        if (allowed.includes(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(tsx?|md)$/.test(entry.name)) {
          const src = fs.readFileSync(full, 'utf8');
          if (/at least 13 years old|aged 13 and over|under 13/i.test(src)) {
            offenders.push(path.relative(process.cwd(), full));
          }
        }
      }
    };
    walk(path.join(process.cwd(), 'src'));
    expect(offenders, `stale under-13 wording in: ${offenders.join(', ')}`).toEqual([]);
  });

  it('lets a minor find the rule without opening the Terms', () => {
    // At least one marketing surface must show it. A rule that only exists in a
    // legal page is found after the decision, not before it.
    const surfaces = required
      .filter(([file]) => file.includes('/app/') && !file.includes('privacy') && !file.includes('terms'))
      .filter(([file]) => /<AgeNotice/.test(read(file)));
    expect(surfaces.length).toBeGreaterThanOrEqual(2);
  });
});
