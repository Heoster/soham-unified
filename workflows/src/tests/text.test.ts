import { assert, assertEqual, suite, test } from './harness';
import { clampText, extractJson, extractNumbers, quoteAppearsIn, splitSentences, stripUrls, tokenOverlap } from '../research/text';

suite('text: quote matching is literal');

test('accepts a verbatim quote, with whitespace and case differences', () => {
  const page = 'The report found that  emissions fell by 12% in the first half of the year.';
  assert(quoteAppearsIn(page, 'emissions fell by 12% in the first half'), 'a verbatim span should match');
  assert(quoteAppearsIn(page, 'THE REPORT FOUND THAT emissions'), 'case should not matter');
});

test('accepts typographic variants of quotes and dashes', () => {
  const page = 'Analysts called it \u201cunprecedented\u201d \u2014 a word rarely used.';
  assert(quoteAppearsIn(page, '"unprecedented" - a word rarely used'), 'curly quotes and em dashes normalise');
});

test('ignores markdown emphasis the page rendered', () => {
  const page = 'Costs **doubled** during the rollout period.';
  assert(quoteAppearsIn(page, 'Costs doubled during the rollout'), 'bold markers are stripped before matching');
});

test('rejects a paraphrase', () => {
  const page = 'The council approved the budget in March after two delays.';
  assert(!quoteAppearsIn(page, 'The council passed the budget in March after two postponements'), 'paraphrase must fail');
});

test('treats an ellipsis as ordered parts', () => {
  const page = 'Revenue rose sharply in 2024. Costs fell by a third over the same period.';
  assert(quoteAppearsIn(page, 'Revenue rose sharply in 2024 ... Costs fell by a third'), 'both parts, in order, match');
  assert(!quoteAppearsIn(page, 'Costs fell by a third ... Revenue rose sharply in 2024'), 'out of order must fail');
  assert(!quoteAppearsIn(page, 'Revenue rose sharply in 2024 ... Margins collapsed entirely'), 'a missing part must fail');
});

test('rejects a quote too short to be evidence', () => {
  assert(!quoteAppearsIn('The cat sat on the mat.', 'the cat'), 'short fragments are not evidence');
});

suite('text: numbers and clauses');

test('keeps numbers that carry evidentiary weight', () => {
  assertEqual(extractNumbers('Prices rose 12.4% while the index hit 1,200 points.'), ['12.4%', '1200'], 'percentages keep their sign; grouped numbers lose their commas');
});

test('keeps a measurement suffix but not an ordinary word', () => {
  assertEqual(extractNumbers('Output reached 40 MW and latency fell to 12 ms.'), ['40 mw', '12 ms'], 'unit suffixes are kept');
});

test('drops small bare counts that would cause false conflicts', () => {
  assertEqual(extractNumbers('Two of the three studies agreed, and 4 were retracted.'), [], 'bare counts under 100 are ignored');
});

test('splits sentences and discards fragments', () => {
  const sentences = splitSentences('Short. The committee published its findings in a long report that covered every district in detail. Another one.');
  assertEqual(sentences.length, 1, 'only the substantial sentence survives');
});

test('clamps on a sentence boundary', () => {
  const text = `${'a'.repeat(100)}. ${'b'.repeat(200)}.`;
  const clamped = clampText(text, 120);
  assert(clamped.endsWith('.'), 'the cut lands after a full stop');
  assertEqual(clamped.length, 101, 'the whole first sentence survives');
});

test('clamps on a word boundary when there is no full stop', () => {
  const text = `${'word '.repeat(60)}end`;
  const clamped = clampText(text, 120);
  assert(clamped.length <= 120, 'the clamp is respected');
  assert(!/\w$/.test(clamped) || clamped.endsWith('word'), 'the text does not end mid-word');
});

test('token overlap separates related from unrelated text', () => {
  assert(tokenOverlap('renewable energy storage costs', 'energy storage costs falling') > 0.3, 'related text overlaps');
  assert(tokenOverlap('renewable energy storage costs', 'cricket scores for the weekend') === 0, 'unrelated text does not');
});

suite('text: JSON recovery');

test('reads bare JSON', () => {
  assertEqual(extractJson<{ a: number }>('{"a":1}'), { a: 1 }, 'plain JSON parses');
});

test('reads JSON inside a code fence', () => {
  assertEqual(extractJson<{ a: number }>('Here you go:\n```json\n{"a":2}\n```\nDone.'), { a: 2 }, 'fenced JSON parses');
});

test('reads JSON embedded in prose', () => {
  assertEqual(extractJson<{ a: number }>('Sure! {"a":3} hope that helps'), { a: 3 }, 'the outermost object is recovered');
});

test('returns null when there is no JSON at all', () => {
  assert(extractJson('I cannot help with that.') === null, 'no JSON is null, not an exception');
});

test('strips URLs a model wrote', () => {
  assertEqual(stripUrls('See https://invented.example/page and www.other.example for more.'), 'See and for more.', 'no URL survives');
});
