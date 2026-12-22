/**
 * The three prompts this pipeline sends, and nothing else.
 *
 * Each one asks for JSON and states the rule the code will enforce anyway. The
 * instruction is not there because the model is trusted to follow it; it is there
 * because a model that understands the rule produces better candidates, and the
 * ones that ignore it are caught downstream instead of reaching the reader.
 *
 * Deliberate omissions: no persona, no "you are a world-class researcher", no
 * request for confidence scores. Confidence a model invents is not a signal, and
 * the report's own uncertainty section is built from what the sources did, not
 * from what the model felt about them.
 */

import type { ResearchPlan, SubQuestion, VerifiedClaim } from './types';

/** Shared footer: the contract every JSON answer has to satisfy. */
const JSON_ONLY = 'Reply with a single JSON object and nothing else. No prose, no code fence.';

export function planPrompt(question: string, maxSubQuestions: number, timeframe?: string): string {
  const anchor = timeframe
    ? `The question is anchored to this period: ${timeframe}. Prefer angles that can be answered with sources from that period.`
    : 'The question has no explicit date. If the answer depends on recent events, say so.';

  return [
    'Turn a question into a small research plan.',
    '',
    `QUESTION: ${question}`,
    anchor,
    '',
    `Write at most ${maxSubQuestions} sub-questions. Fewer is better: each one costs real searches and real page reads.`,
    'Each sub-question needs:',
    '  "question"  — what must be established, phrased so a source could answer it.',
    '  "why"       — one short line on why the answer depends on it.',
    '  "queries"   — 1 to 2 web search queries. Plain keywords, no operators, no quotes.',
    '',
    'Also return:',
    '  "intent"         — one line: what the finished report will establish.',
    '  "needsFreshData" — true only if the answer changes with the news cycle.',
    '  "caveats"        — anything you cannot research from public sources. Empty array if none.',
    '',
    'Shape:',
    '{"intent": string, "needsFreshData": boolean, "caveats": string[], "subQuestions": [{"question": string, "why": string, "queries": string[]}]}',
    '',
    JSON_ONLY,
  ].join('\n');
}

export function extractPrompt(subQuestion: string, sourceTitle: string, excerpts: string[]): string {
  return [
    'Extract the claims this page makes about one sub-question.',
    '',
    `SUB-QUESTION: ${subQuestion}`,
    `PAGE: ${sourceTitle}`,
    '',
    'EXCERPTS (the only text you may quote):',
    ...excerpts.map((excerpt, index) => `[${index + 1}] ${excerpt}`),
    '',
    'For each claim:',
    '  "text"  — the claim in one plain sentence, using only what the excerpts state.',
    '  "quote" — a VERBATIM span copied from the excerpts that supports it, 15 to 300 characters.',
    '',
    'Rules:',
    '  - At most 4 claims. Zero is a valid answer when the page does not address the sub-question.',
    '  - The quote is checked character by character against the page. A paraphrase fails and the claim is discarded.',
    '  - Do not add numbers, dates or names that are not in the quote.',
    '  - Skip anything that is opinion, promotional, or about a different question.',
    '',
    'Shape:',
    '{"claims": [{"text": string, "quote": string}]}',
    '',
    JSON_ONLY,
  ].join('\n');
}

export function synthesisPrompt(
  plan: ResearchPlan,
  claims: VerifiedClaim[],
  language?: string,
): string {
  const languageLine = language
    ? `Write the report in ${languageName(language)}.`
    : 'Write the report in the language of the question.';

  return [
    'Write the body of a research report from numbered claims. You are an editor, not a researcher.',
    '',
    `QUESTION: ${plan.question}`,
    `INTENT: ${plan.intent}`,
    languageLine,
    '',
    plan.subQuestions.length
      ? ['The report should answer these angles:', ...plan.subQuestions.map(question => `  - ${question.question}`)].join('\n')
      : '',
    '',
    'CLAIMS (the only facts available):',
    ...claims.map(claim => `${claim.id} | ${claim.text}${claim.status === 'conflicted' ? ' | DISPUTED' : claim.status === 'single-source' ? ' | single source' : ''}`),
    '',
    'Rules:',
    '  - Every factual sentence must end with the claim ids it rests on, written as {{c1}} or {{c1,c2}}.',
    '  - Use no fact that is not in the claim list. No outside knowledge, not even to define a term.',
    '  - Never write a URL. Citations are added from the claim ids and nothing else.',
    '  - Mark a DISPUTED claim as disputed in the sentence itself, with both positions.',
    '  - If the claims cannot answer the question, say exactly that and stop. A short honest report beats a padded one.',
    '  - 2 to 5 sections, each 2 to 6 sentences. No section that only restates the question.',
    '',
    'Shape:',
    '{"sections": [{"heading": string, "body": string}]}',
    '',
    JSON_ONLY,
  ]
    .filter(line => line !== '')
    .join('\n');
}

/** Best-effort human name for a language tag, so a prompt says more than `es`. */
function languageName(tag: string): string {
  const base = tag.split('-')[0].toLowerCase();
  const names: Record<string, string> = {
    en: 'English', hi: 'Hindi', es: 'Spanish', fr: 'French', de: 'German', pt: 'Portuguese',
    ar: 'Arabic', bn: 'Bengali', zh: 'Chinese', ja: 'Japanese', ko: 'Korean', ru: 'Russian',
    ta: 'Tamil', te: 'Telugu', mr: 'Marathi', ur: 'Urdu', id: 'Indonesian', it: 'Italian',
  };
  return names[base] ?? tag;
}

/** A sub-question's search queries, always at least one and always non-empty. */
export function usableQueries(subQuestion: SubQuestion, limit = 2): string[] {
  const queries = subQuestion.queries
    .map(query => query.replace(/\s+/g, ' ').trim())
    .filter(query => query.length >= 3 && query.length <= 200);

  const unique = [...new Set(queries.map(query => query.toLowerCase()))].map(
    lower => queries.find(query => query.toLowerCase() === lower)!,
  );

  // A plan entry with no usable query is still a sub-question; fall back to the
  // sub-question text itself rather than silently dropping an angle.
  if (unique.length === 0) return [subQuestion.question.slice(0, 200)];
  return unique.slice(0, limit);
}
