import { assert, assertEqual, suite, test } from './harness';
import { admitClaim, canonicalUrl, isReadablePage, rankSources, verifyClaims } from '../research/evidence';
import type { Claim, SourceHit } from '../research/types';

const PAGE = 'Emissions in the region fell by 12% during the first half of the year, the agency said in its annual review ' +
  'of air quality, which covered every district.\nCritics argued the measurement excluded aviation and shipping entirely, and that ' +
  'the reported decline would be smaller if either were counted in the total for the first half.';

function claim(overrides: Partial<Claim> & { id: string; text: string; quote: string; sourceUrl: string }): Claim {
  return {
    subQuestion: 'Did emissions fall?',
    numbers: [],
    ...overrides,
  };
}

suite('evidence: admission');

test('admits a claim whose quote is in the page', () => {
  const admitted = admitClaim({
    id: 'c1',
    text: 'Regional emissions fell by 12% in the first half.',
    quote: 'Emissions in the region fell by 12% during the first half',
    sourceUrl: 'https://a.example/report',
    subQuestion: 'Did emissions fall?',
    sourceText: PAGE,
  });

  assert(admitted !== null, 'a quotable claim is admitted');
  assertEqual(admitted?.numbers, ['12%'], 'numbers are lifted from the claim for cross-checking');
});

test('rejects a claim whose quote is fabricated', () => {
  const admitted = admitClaim({
    id: 'c1',
    text: 'Emissions collapsed by 40% after the policy took effect.',
    quote: 'Emissions collapsed by 40% after the policy took effect',
    sourceUrl: 'https://a.example/report',
    subQuestion: 'Did emissions fall?',
    sourceText: PAGE,
  });

  assert(admitted === null, 'a fabricated quote must never reach the report');
});

test('rejects quotes that are too short to be evidence', () => {
  const admitted = admitClaim({
    id: 'c1',
    text: 'Something happened here that needs support.',
    quote: 'fell by 12%',
    sourceUrl: 'https://a.example/report',
    subQuestion: 'Did emissions fall?',
    sourceText: PAGE,
  });
  assert(admitted === null, 'a four-word quote is not support');
});

suite('evidence: source ranking');

test('deduplicates the same page from several providers', () => {
  const hits: SourceHit[] = [
    { url: 'https://www.a.example/report', title: 'Emissions report' },
    { url: 'https://a.example/report?utm_source=brave', title: 'Emissions report' },
    { url: 'https://b.example/analysis', title: 'Emissions analysis' },
  ];

  const ranked = rankSources(hits, 'emissions report analysis', 5);
  assertEqual(ranked.length, 2, 'query-string duplicates collapse to one page');
});

test('rejects binaries and non-http schemes', () => {
  const ranked = rankSources(
    [
      { url: 'https://a.example/paper.pdf', title: 'Paper' },
      { url: 'ftp://a.example/data', title: 'Data' },
      { url: 'https://a.example/page', title: 'Emissions page' },
    ],
    'emissions',
    5,
  );
  assertEqual(ranked.map(hit => hit.url), ['https://a.example/page'], 'only readable pages survive');
});

test('a page of navigation is not readable', () => {
  assert(!isReadablePage({ url: 'https://a.example', text: 'Home | About | Contact' }), 'too short to be prose');
  assert(isReadablePage({ url: 'https://a.example', text: PAGE }), 'prose is readable');
  assert(!isReadablePage({ url: 'https://a.example', text: PAGE, error: 'timeout' }), 'an errored page is not readable');
});

suite('evidence: verification');

test('marks a claim corroborated by two sources', () => {
  const verified = verifyClaims([
    claim({ id: 'c1', text: 'Regional emissions fell by 12 percent in the first half of the year.', quote: 'fell by 12%', sourceUrl: 'https://a.example/1' }),
    claim({ id: 'c2', text: 'Regional emissions fell by 12 percent during the first half of the year.', quote: 'fell by 12%', sourceUrl: 'https://b.example/2' }),
  ]);

  assertEqual(verified.length, 1, 'the same claim from two sources is one group');
  assertEqual(verified[0].status, 'corroborated', 'two sources corroborate');
  assertEqual(verified[0].support, 2, 'support counts distinct sources');
});

test('marks a claim from one source as single-source', () => {
  const verified = verifyClaims([
    claim({ id: 'c1', text: 'The measurement excluded aviation and shipping entirely.', quote: 'excluded aviation', sourceUrl: 'https://a.example/1' }),
  ]);
  assertEqual(verified[0].status, 'single-source', 'one source is labelled, not promoted');
});

test('marks a claim with disagreeing numbers as conflicted', () => {
  const verified = verifyClaims([
    claim({ id: 'c1', text: 'Regional emissions fell by 12 percent in the first half.', quote: '12%', sourceUrl: 'https://a.example/1', numbers: ['12 percent'] }),
    claim({ id: 'c2', text: 'Regional emissions fell by 40 percent in the first half.', quote: '40%', sourceUrl: 'https://b.example/2', numbers: ['40 percent'] }),
  ]);

  const conflicted = verified.find(entry => entry.status === 'conflicted');
  assert(conflicted !== undefined, 'a numeric disagreement is a conflict');
  assertEqual(conflicted?.conflict?.sourceUrl, 'https://b.example/2', 'the conflicting source is recorded');
});

test('a claim repeated by the same source is not corroboration', () => {
  const verified = verifyClaims([
    claim({ id: 'c1', text: 'Regional emissions fell by 12 percent in the first half.', quote: 'a', sourceUrl: 'https://a.example/1' }),
    claim({ id: 'c2', text: 'Regional emissions fell by 12 percent during the first half.', quote: 'b', sourceUrl: 'https://a.example/1' }),
  ]);
  assertEqual(verified[0].status, 'single-source', 'one page saying it twice is still one source');
});

test('canonical URLs ignore scheme, www and trailing slashes', () => {
  assertEqual(canonicalUrl('https://www.a.example/path/'), canonicalUrl('http://a.example/path'), 'same page, same key');
});
