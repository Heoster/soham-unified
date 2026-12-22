import { assert, assertEqual, assertRejects, suite, test } from './harness';
import { createFakeDeps, createWorld, fakePage } from './fakes';
import { extractPhase, planPhase, synthesisePhase, verifyPhase, assemblePhase, selectPages } from '../research/phases';
import { DEPTH_BUDGETS } from '../research/types';
import type { Claim } from '../research/types';

const REQUEST = { question: 'Did regional emissions fall in 2026?', depth: 'quick' as const };

suite('phases: planning');

test('a readable plan is used as given', async () => {
  const deps = createFakeDeps(createWorld());
  const { plan, warnings } = await planPhase(REQUEST, deps);

  assertEqual(plan.subQuestions.length, 2, 'both sub-questions survive');
  assertEqual(warnings.length, 0, 'no warnings for a clean plan');
  assert(plan.subQuestions[0].queries.length >= 1, 'each sub-question carries a query');
});

test('a failed planning call degrades instead of failing the run', async () => {
  const deps = createFakeDeps(createWorld({ failPlan: true }));
  const { plan, warnings } = await planPhase(REQUEST, deps);

  assertEqual(plan.subQuestions.length, 1, 'the question itself becomes the single angle');
  assert(warnings.some(warning => warning.includes('Planning failed')), 'the failure is reported');
  assert(plan.caveats.some(caveat => caveat.includes('no usable plan')), 'the report will admit the fallback');
});

test('unreadable plan JSON degrades the same way', async () => {
  const deps = createFakeDeps(createWorld({ planReply: 'I would rather not answer in JSON.' }));
  const { plan } = await planPhase(REQUEST, deps);
  assertEqual(plan.subQuestions.length, 1, 'the question is researched directly');
});

test('a plan is capped at the depth budget', async () => {
  const many = {
    intent: 'x',
    needsFreshData: false,
    caveats: [],
    subQuestions: Array.from({ length: 12 }, (_unused, index) => ({
      question: `Sub-question number ${index} about the topic at hand`,
      why: 'because',
      queries: [`query ${index}`],
    })),
  };

  const deps = createFakeDeps(createWorld({ planReply: JSON.stringify(many) }));
  const { plan } = await planPhase({ question: 'A question about the topic at hand', depth: 'quick' }, deps);
  assertEqual(plan.subQuestions.length, DEPTH_BUDGETS.quick.subQuestions, 'quick depth never plans more than its budget');
});

suite('phases: extraction');

test('keeps only claims whose quote is in the page', async () => {
  const page = fakePage('https://a.example/report', 'Report', [
    'Emissions in the region fell by 12% during the first half of the year, the agency said in its annual review of air quality.',
    'Critics argued the measurement excluded aviation and shipping entirely from the total, and that the decline would be smaller if either were counted.',
  ]);

  const world = createWorld({ pages: { [page.url]: page }, fabricateEveryOtherClaim: true });
  const deps = createFakeDeps(world);
  const result = await extractPhase({ page, subQuestion: 'Did emissions fall, and what do critics say about the measurement?', maxChars: 6_000 }, deps);

  assertEqual(result.claims.length, 1, 'the fabricated claim is dropped');
  assertEqual(result.dropped, 1, 'the drop is counted');
  assert(result.warnings.some(warning => warning.includes('not in the page')), 'the drop is reported');
});

test('an unreadable page costs no model call', async () => {
  const page = fakePage('https://a.example/thin', 'Thin', ['Too short to matter.']);
  const world = createWorld({ pages: { [page.url]: page } });
  const deps = createFakeDeps(world);

  const result = await extractPhase({ page, subQuestion: 'Anything?', maxChars: 6_000 }, deps);
  assertEqual(result.claims.length, 0, 'nothing extracted');
  assertEqual(world.modelCalls.length, 0, 'no model call was spent on a page with no prose');
});

suite('phases: verification and writing');

test('claims are renumbered so markers are stable', async () => {
  const claims: Claim[] = [
    { id: 'p0', text: 'Emissions fell by 12 percent in the first half of the year.', quote: 'q1', sourceUrl: 'https://a.example', subQuestion: 's', numbers: [] },
    { id: 'p1', text: 'The measurement excluded aviation from the total, critics said.', quote: 'q2', sourceUrl: 'https://b.example', subQuestion: 's', numbers: [] },
  ];

  const { claims: verified } = await verifyPhase({ claims });
  assertEqual(verified.map(claim => claim.id).sort(), ['c1', 'c2'], 'ids are canonical after verification');
});

test('writing with no evidence is an error, not an empty report', async () => {
  const deps = createFakeDeps(createWorld());
  await assertRejects(
    () => synthesisePhase({ plan: { question: 'q', depth: 'quick', intent: 'i', subQuestions: [], needsFreshData: false, caveats: [] }, claims: [] }, deps),
    /NO_EVIDENCE/,
    'an empty evidence set must throw',
  );
});

test('markers pointing at unknown claims are removed before rendering', async () => {
  const deps = createFakeDeps(createWorld());
  const claims = [
    { id: 'c1', text: 'Emissions fell by 12 percent in the first half.', quote: 'q', sourceUrl: 'https://a.example', subQuestion: 's', numbers: [], support: 1, corroboratedBy: [], status: 'single-source' as const },
  ];

  const result = await synthesisePhase(
    { plan: { question: 'q', depth: 'quick', intent: 'i', subQuestions: [], needsFreshData: false, caveats: [] }, claims },
    deps,
  );

  const body = result.sections.map(section => section.body).join(' ');
  assert(!body.includes('c999'), 'a claim that does not exist is not cited');
  assert(body.includes('{{c1}}'), 'a real claim keeps its marker');
  assert(!body.includes('invented.example'), 'a URL the model wrote is stripped');
});

test('citations are numbered in the order they are first used', async () => {
  const deps = createFakeDeps(createWorld());
  const claims = [
    { id: 'c1', text: 'First fact about the thing, stated plainly.', quote: 'q1', sourceUrl: 'https://a.example/1', subQuestion: 's', numbers: [], support: 2, corroboratedBy: ['https://b.example/2'], status: 'corroborated' as const },
    { id: 'c2', text: 'Second fact about the thing, also plainly stated.', quote: 'q2', sourceUrl: 'https://b.example/2', subQuestion: 's', numbers: [], support: 1, corroboratedBy: [], status: 'single-source' as const },
  ];

  const report = await assemblePhase(
    {
      request: REQUEST,
      plan: { question: REQUEST.question, depth: 'quick', intent: 'Establish the facts.', subQuestions: [], needsFreshData: false, caveats: [] },
      claims,
      sections: [
        { heading: 'First', body: 'One point {{c2}}.', claimIds: ['c2'] },
        { heading: 'Second', body: 'Another point {{c1,c2}}.', claimIds: ['c1', 'c2'] },
      ],
      pages: [
        { url: 'https://a.example/1', title: 'A', text: 'x' },
        { url: 'https://b.example/2', title: 'B', text: 'y' },
      ],
      warnings: [],
      stats: { searches: 2, pagesRead: 2, pagesFailed: 0, claimsExtracted: 2, claimsDropped: 0, modelCalls: 3 },
      startedAt: deps.now().getTime() - 5_000,
    },
    deps,
  );

  assertEqual(report.sections[0].body, 'One point [1].', 'the first cited source becomes [1]');
  assertEqual(report.sections[1].body, 'Another point [1][2].', 'a repeated citation keeps its number');
  assertEqual(report.citations.length, 2, 'two distinct sources are cited');
  assert(report.markdown.includes('## Sources'), 'the source list is part of the markdown');
  assert(report.markdown.includes('Single source only'), 'weak evidence is named in the report');
});

suite('phases: page selection');

test('pages are spread across sub-questions rather than taken from the best one', () => {
  const perQuestion = [
    { subQuestion: 'a', hits: [{ url: 'https://a1.example', title: 'a1' }, { url: 'https://a2.example', title: 'a2' }, { url: 'https://a3.example', title: 'a3' }] },
    { subQuestion: 'b', hits: [{ url: 'https://b1.example', title: 'b1' }, { url: 'https://b2.example', title: 'b2' }] },
  ];

  const chosen = selectPages(perQuestion, { ...DEPTH_BUDGETS.quick, pagesToRead: 3 });
  assertEqual(
    chosen.map(page => page.url),
    ['https://a1.example', 'https://b1.example', 'https://a2.example'],
    'round robin: one from each angle, then the second best',
  );
});
