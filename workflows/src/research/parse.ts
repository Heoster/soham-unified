/**
 * Turning model replies into structures, defensively.
 *
 * Prompts ask for JSON; models sometimes wrap it in prose, sometimes in a fence,
 * sometimes they return a slightly different key. This module accepts the
 * variations that carry the same meaning and rejects the rest — it never guesses
 * a fact, and it never turns a malformed reply into an empty-looking success.
 */

import { ResearchError } from '../errors';
import type { DepthBudget, ReportSection, ResearchDepth, ResearchPlan, SubQuestion } from './types';
import { extractJson, splitSentences, stripUrls } from './text';
import { usableQueries } from './prompts';

interface RawPlan {
  intent?: unknown;
  needsFreshData?: unknown;
  caveats?: unknown;
  subQuestions?: unknown;
  sub_questions?: unknown;
  questions?: unknown;
}

/**
 * Parse a plan, falling back to a single direct sub-question when the reply is
 * unusable.
 *
 * The fallback is deliberate. A plan is an optimisation — it decides which angles
 * to search — and losing it should degrade the answer, not fail the run. The
 * caveat it adds is how the report admits the degradation.
 */
export function parsePlan(
  raw: string,
  request: { question: string; depth: ResearchDepth },
  budget: DepthBudget,
): ResearchPlan {
  const parsed = extractJson<RawPlan>(raw);
  const base = {
    question: request.question,
    depth: request.depth,
  };

  if (!parsed || typeof parsed !== 'object') {
    return {
      ...base,
      intent: `Answer the question directly: ${request.question}`,
      needsFreshData: true,
      subQuestions: [
        {
          question: request.question,
          why: 'The planning step returned no usable JSON, so the question was researched as asked.',
          queries: [trimQuery(request.question)],
        },
      ],
      caveats: ['The planning step returned no usable plan; the question was researched directly.'],
    };
  }

  const rawSubQuestions = parsed.subQuestions ?? parsed.sub_questions ?? parsed.questions;
  const subQuestions = normaliseSubQuestions(rawSubQuestions, budget.subQuestions);

  if (subQuestions.length === 0) {
    subQuestions.push({
      question: request.question,
      why: 'The plan named no usable sub-question, so the question itself was researched.',
      queries: [trimQuery(request.question)],
    });
  }

  const caveats = asStringArray(parsed.caveats).slice(0, 5);

  return {
    ...base,
    intent: asString(parsed.intent).slice(0, 400) || `Answer: ${request.question}`,
    needsFreshData: parsed.needsFreshData === true,
    subQuestions,
    caveats,
  };
}

function normaliseSubQuestions(raw: unknown, limit: number): SubQuestion[] {
  if (!Array.isArray(raw)) return [];

  const seen = new Set<string>();
  const result: SubQuestion[] = [];

  for (const entry of raw) {
    const item = (entry ?? {}) as Record<string, unknown>;
    const question =
      asString(item.question) || asString(item.q) || asString(item.subQuestion) || asString(item.text);
    const cleaned = question.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (cleaned.length < 8) continue;

    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const queries = asStringArray(item.queries ?? item.query ?? item.search);
    result.push({
      question: cleaned,
      why: asString(item.why).slice(0, 240) || 'Supports the answer.',
      queries: usableQueries({ question: cleaned, why: '', queries }, 2),
    });

    if (result.length >= limit) break;
  }

  return result;
}

/** Claim candidates from one page, already shape-checked but not yet verified. */
export function parseClaimCandidates(raw: string): Array<{ text: string; quote: string }> {
  const parsed = extractJson<{ claims?: unknown } | unknown[]>(raw);
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { claims?: unknown } | null)?.claims)
      ? ((parsed as { claims: unknown[] }).claims)
      : [];

  const claims: Array<{ text: string; quote: string }> = [];

  for (const entry of list.slice(0, 6)) {
    const item = (entry ?? {}) as Record<string, unknown>;
    const text = asString(item.text ?? item.claim ?? item.statement);
    const quote = asString(item.quote ?? item.evidence ?? item.excerpt ?? item.sourceQuote);
    if (text.length < 12 || quote.length < 12) continue;
    claims.push({ text: text.slice(0, 500), quote: quote.slice(0, 600) });
  }

  return claims;
}

/**
 * Sections from the synthesis step.
 *
 * Model-written URLs are stripped here rather than trusted: the only links a
 * report may contain are the ones this service read, and those are added from the
 * citation registry at render time.
 */
export function parseSections(raw: string): ReportSection[] {
  const parsed = extractJson<{ sections?: unknown; report?: unknown } | unknown[]>(raw);
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { sections?: unknown } | null)?.sections)
      ? ((parsed as { sections: unknown[] }).sections)
      : Array.isArray((parsed as { report?: unknown } | null)?.report)
        ? ((parsed as { report: unknown[] }).report)
        : [];

  if (list.length === 0) {
    throw new ResearchError('SYNTHESIS_UNREADABLE', 'The synthesis step returned no sections.', {
      retryable: true,
    });
  }

  const sections: ReportSection[] = [];

  for (const entry of list.slice(0, 8)) {
    const item = (entry ?? {}) as Record<string, unknown>;
    const heading = asString(item.heading ?? item.title).replace(/\s+/g, ' ').trim().slice(0, 120);
    const body = stripUrls(asString(item.body ?? item.text ?? item.content));
    if (!body.trim()) continue;

    const claimIds = [...body.matchAll(/\{\{([^}]+)\}\}/g)]
      .flatMap(match => match[1].split(/[,\s]+/))
      .map(id => id.trim())
      .filter(id => /^c\d+$/i.test(id));

    sections.push({
      heading: heading || `Finding ${sections.length + 1}`,
      body: body.trim(),
      claimIds: [...new Set(claimIds.map(id => id.toLowerCase()))],
    });
  }

  if (sections.length === 0) {
    throw new ResearchError('SYNTHESIS_UNREADABLE', 'Every section the model returned was empty.');
  }

  return sections;
}

/** Prose fallback: when a reply has no JSON, use its sentences as the body. */
export function proseFallbackSections(raw: string): ReportSection[] {
  const body = stripUrls(raw).trim();
  if (body.length < 80) return [];

  return [
    {
      heading: 'Findings',
      body,
      claimIds: [...new Set([...body.matchAll(/\{\{([^}]+)\}\}/g)].map(match => match[1].trim().toLowerCase()))],
    },
  ];
}

/** Sentences that read as prose rather than navigation, for a last-resort body. */
export function sentencesAsBody(raw: string, maxSentences = 6): string {
  return splitSentences(raw).slice(0, maxSentences).join(' ');
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(asString).filter(Boolean);
  const single = asString(value);
  return single ? [single] : [];
}

function trimQuery(question: string): string {
  return question.replace(/\s+/g, ' ').trim().slice(0, 200);
}
