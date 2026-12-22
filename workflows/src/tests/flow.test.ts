import { assert, assertEqual, assertRejects, assertThrows, suite, test } from './harness';
import { createFakeContext, createFakeDeps, createWorld, fakePage } from './fakes';
import { normaliseRequest, runDeepResearch, runSourceDigest, type ResearchTasks } from '../research/flow';
import { extractPhase, readPhase, searchPhase } from '../research/phases';
import { DEPTH_BUDGETS } from '../research/types';
import type { ExtractTaskInput, ReadTaskInput, SearchTaskInput } from '../research/flow';
import type { ResearchDeps } from '../research/types';

const PAGE_A = fakePage('https://a.example/emissions', 'Agency report', [
  'Emissions in the region fell by 12% during the first half of the year, the agency said in its annual review of air quality, which covered every district it monitors.',
  'The agency attributed the decline to a milder winter and to the closure of two coal plants in the spring, and said the trend would continue into next year.',
]);
const PAGE_B = fakePage('https://b.example/analysis', 'Independent analysis', [
  'Emissions in the region fell by 12% during the first half of the year according to independent estimates published by two universities in the region.',
  'Critics argued the measurement excluded aviation and shipping entirely from the reported total, which they said overstated the improvement in air quality.',
]);

function tasksFor(deps: ResearchDeps): ResearchTasks {
  return {
    search: { name: 'searchSources', func: (_ctx: unknown, input: SearchTaskInput) => searchPhase(input, deps) },
    read: { name: 'readSource', func: (_ctx: unknown, input: ReadTaskInput) => readPhase(input, deps) },
    extract: { name: 'extractClaims', func: (_ctx: unknown, input: ExtractTaskInput) => extractPhase(input, deps) },
  };
}

function world() {
  return createWorld({
    pages: { [PAGE_A.url]: PAGE_A, [PAGE_B.url]: PAGE_B },
    searchResults: {
      'thing state 2026': [
        { url: PAGE_A.url, title: PAGE_A.title ?? 'Agency report', snippet: 'Emissions in the region fell by 12%' },
        { url: PAGE_B.url, title: PAGE_B.title ?? 'Independent analysis', snippet: 'independent estimates' },
      ],
      'thing criticism': [
        { url: PAGE_B.url, title: PAGE_B.title ?? 'Independent analysis', snippet: 'Critics argued the measurement excluded aviation' },
      ],
    },
  });
}

suite('flow: request handling');

test('rejects a question that is too short to research', () => {
  assertThrows(() => normaliseRequest({ question: 'hi' }), 'at least 8 characters', 'the error names its cause');
  assertThrows(() => normaliseRequest({ question: 'x'.repeat(2_000) }), 'longer than', 'an oversized question is refused');
});

test('an unknown depth falls back to standard rather than failing', () => {
  const request = normaliseRequest({ question: 'A perfectly reasonable question about a topic', depth: 'exhaustive' });
  assertEqual(request.depth, 'standard', 'unknown depth is standard');
});

test('a malformed language tag is dropped, not passed through', () => {
  const request = normaliseRequest({ question: 'A perfectly reasonable question about a topic', language: '../../etc/passwd' });
  assertEqual(request.language, undefined, 'only a language tag-shaped string survives');
});

test('a bare string is accepted as the question', () => {
  const request = normaliseRequest('Is there any evidence that the policy worked?');
  assertEqual(request.question, 'Is there any evidence that the policy worked?', 'a string input is the question');
});

suite('flow: end to end');

test('a run produces a report whose every citation was actually read', async () => {
  const w = world();
  const deps = createFakeDeps(w);
  const ctx = createFakeContext();

  const report = await runDeepResearch(ctx, tasksFor(deps), deps, { question: 'Did regional emissions fall in 2026?', depth: 'quick' });

  assert(report.markdown.length > 200, 'the report has a body');
  assertEqual(ctx.steps, ['plan', 'verify', 'synthesise', 'assemble'], 'steps run in the documented order');
  assert(ctx.invokes.filter(name => name === 'searchSources').length === 2, 'one search run per sub-question');
  assert(ctx.invokes.includes('readSource'), 'pages are read by their own task runs');
  assert(ctx.invokes.includes('extractClaims'), 'claims are extracted by their own task runs');

  const readUrls = new Set([PAGE_A.url, PAGE_B.url]);
  for (const citation of report.citations) {
    assert(readUrls.has(citation.url), `citation ${citation.url} must be a page this run read`);
  }

  assert(!report.markdown.includes('invented.example'), 'a URL the model wrote never reaches the report');
  assert(report.markdown.includes('## Sources'), 'the source list is present');
  assert(report.markdown.includes('## How this was produced'), 'the method section is present');
  assert(report.stats.modelCalls >= 3, 'plan, extractions and synthesis are counted');
  assert(report.stats.claimsExtracted >= 2, 'claims came through verification');
});

test('the same run twice produces the same report', async () => {
  const first = await runDeepResearch(createFakeContext(), tasksFor(createFakeDeps(world())), createFakeDeps(world()), {
    question: 'Did regional emissions fall in 2026?',
    depth: 'quick',
  });
  const second = await runDeepResearch(createFakeContext(), tasksFor(createFakeDeps(world())), createFakeDeps(world()), {
    question: 'Did regional emissions fall in 2026?',
    depth: 'quick',
  });

  assertEqual(first.markdown, second.markdown, 'the pipeline is deterministic given the same inputs');
});

test('a fabricated quote is dropped and the drop is visible in the report', async () => {
  const w = createWorld({ ...world(), fabricateEveryOtherClaim: true });
  const deps = createFakeDeps(w);
  const report = await runDeepResearch(createFakeContext(), tasksFor(deps), deps, {
    question: 'Did regional emissions fall in 2026?',
    depth: 'quick',
  });

  assert(report.stats.claimsDropped > 0, 'the fabricated claim was discarded');
  assert(
    report.markdown.includes('were discarded because their quote was not in the source') ||
      report.markdown.includes('discarded because their quote was not in the source'),
    'the method section admits how many were discarded',
  );
});

test('no search results is a named failure, not an empty report', async () => {
  const deps = createFakeDeps(createWorld());
  await assertRejects(
    () => runDeepResearch(createFakeContext(), tasksFor(deps), deps, { question: 'A question nothing can answer', depth: 'quick' }),
    /NO_SOURCES/,
    'an empty search set fails with its own code',
  );
});

test('one failing search provider does not lose the other angle', async () => {
  const w = createWorld({
    ...world(),
    failingQueries: ['thing criticism'],
  });
  const deps = createFakeDeps(w);
  const report = await runDeepResearch(createFakeContext(), tasksFor(deps), deps, {
    question: 'Did regional emissions fall in 2026?',
    depth: 'quick',
  });

  assert(report.warnings.some(warning => warning.includes('thing criticism')), 'the failed query is reported');
  assert(report.citations.length > 0, 'the surviving angle still produced sources');
});

test('unreadable pages are counted and the run continues', async () => {
  const w = world();
  const deps = createFakeDeps({
    ...w,
    pages: { [PAGE_A.url]: PAGE_A }, // B is missing, so the reader reports an error
  });

  const report = await runDeepResearch(createFakeContext(), tasksFor(deps), deps, {
    question: 'Did regional emissions fall in 2026?',
    depth: 'quick',
  });

  assert(report.stats.pagesFailed >= 1, 'the failure is counted');
  assert(report.markdown.includes('could not be read'), 'the report says a page was missed');
});

suite('flow: budgets');

test('extraction never exceeds the depth budget', async () => {
  const pages: Record<string, ReturnType<typeof fakePage>> = {};
  const hits = [];
  for (let index = 0; index < 10; index++) {
    const url = `https://p${index}.example/page`;
    pages[url] = fakePage(url, `Page ${index}`, [
      `Emissions in the region fell by ${10 + index}% during the first half of the year, page ${index} reported in its annual review.`,
      `The agency attributed the decline to a milder winter and to the closure of two coal plants in the spring, page ${index} added.`,
      `Independent analysts said the trend was visible across every district they surveyed during the same six-month period, page ${index} noted.`,
    ]);
    hits.push({ url, title: `Page ${index}` });
  }

  const deps = createFakeDeps(createWorld({ pages, searchResults: { 'thing state 2026': hits, 'thing criticism': hits } }));
  const report = await runDeepResearch(createFakeContext(), tasksFor(deps), deps, {
    question: 'Did regional emissions fall in 2026?',
    depth: 'deep',
  });

  assert(report.stats.pagesRead <= DEPTH_BUDGETS.deep.pagesToRead, 'no more pages than the deep budget allows');
  assert(
    report.stats.modelCalls <= DEPTH_BUDGETS.deep.maxModelCalls,
    `model calls (${report.stats.modelCalls}) stay inside the deep budget (${DEPTH_BUDGETS.deep.maxModelCalls})`,
  );
});

suite('flow: digest');

test('a digest quotes only from the page it was given', async () => {
  const deps = createFakeDeps(createWorld({ pages: { [PAGE_A.url]: PAGE_A } }));
  const digest = await runSourceDigest(createFakeContext(), tasksFor(deps), deps, { url: PAGE_A.url });

  assert(digest.claims.length > 0, 'claims were found');
  for (const claim of digest.claims) {
    assert(PAGE_A.text.includes(claim.quote), 'every quote is on the page');
  }
  assert(digest.markdown.includes(PAGE_A.url), 'the source is named');
});

test('a digest of an unreadable URL fails by name', async () => {
  const deps = createFakeDeps(createWorld());
  await assertRejects(
    () => runSourceDigest(createFakeContext(), tasksFor(deps), deps, { url: 'https://nowhere.example/x' }),
    /NO_SOURCES/,
    'an unreadable page is a named failure',
  );
});

test('a digest rejects a non-URL input', async () => {
  const deps = createFakeDeps(createWorld());
  await assertRejects(
    () => runSourceDigest(createFakeContext(), tasksFor(deps), deps, { url: 'not a url' }),
    /BAD_REQUEST/,
    'input is validated before any call is made',
  );
});
