/**
 * The research pipeline, as plain functions.
 *
 * ── Why these are not `ctx.step` callbacks ──────────────────────────────────
 *
 * Render replays a flow from the top after every crash, sleep and suspend, and
 * returns recorded results for steps that already finished. That only works if
 * the code between steps is deterministic and cheap: no fetching, no clock reads,
 * no randomness outside a step. Every phase below is therefore a pure-ish
 * function of its arguments plus an injected `ResearchDeps`, and the durable
 * wrapper lives entirely in `flow.ts`. The result is that the same code runs
 * under Render (durable), under `node dist/local.js` (in-process), and under the
 * test harness (with fakes) without a second implementation to drift.
 *
 * ── The shape of a run ──────────────────────────────────────────────────────
 *
 *   plan        one model call, produces the angles worth researching
 *   search      one task run per sub-question, fanned out
 *   read        one task run per chosen page, fanned out
 *   extract     one model call per readable page, quotes verified against it
 *   verify      pure: group claims across sources, mark corroborated/conflicted
 *   synthesise  one model call, sections that cite claim ids only
 *   assemble    pure: render markdown, number citations, write the caveats
 *
 * Nothing about that shape requires Render; the flow is what makes it survive a
 * machine disappearing halfway through.
 */

import { ResearchError, describeError } from '../errors';
import type {
  Claim,
  VerifiedClaim,
  Citation,
  DepthBudget,
  PageRead,
  ReportSection,
  ResearchDeps,
  ResearchPlan,
  ResearchReport,
  ResearchRequest,
  ResearchStats,
  SourceHit,
  SubQuestion,
} from './types';
import { DEPTH_BUDGETS } from './types';
import { canonicalUrl, isReadablePage, rankSources, verifyClaims, admitClaim, candidateQuotes } from './evidence';
import { clampText, quoteAppearsIn, stripUrls } from './text';
import { extractPrompt, planPrompt, synthesisPrompt } from './prompts';
import { parseClaimCandidates, parsePlan, parseSections, proseFallbackSections } from './parse';
import { renderReport } from './report';

/** Soft cap on concurrent chained task runs. Render would accept more; upstreams would not. */
export const MAX_FANOUT = 6;

/* ─── 1. Plan ─────────────────────────────────────────────────────────────── */

export interface PlanResult {
  plan: ResearchPlan;
  warnings: string[];
  modelCalls: number;
}

export async function planPhase(request: ResearchRequest, deps: ResearchDeps): Promise<PlanResult> {
  const budget = DEPTH_BUDGETS[request.depth];
  const warnings: string[] = [];

  let raw = '';
  try {
    const completion = await deps.model(planPrompt(request.question, budget.subQuestions, request.timeframe), {
      system: 'You plan research. You answer with JSON only.',
      maxTokens: 1_200,
      temperature: 0.2,
    });
    raw = completion.text;
  } catch (error) {
    // A failed plan is not a failed run: the fallback researches the question as
    // asked. It is slower and blunter, and the report says so.
    warnings.push(`Planning failed (${describeError(error)}); researched the question directly.`);
  }

  const plan = parsePlan(raw, { question: request.question, depth: request.depth }, budget);
  deps.log?.('plan', {
    subQuestions: plan.subQuestions.length,
    needsFreshData: plan.needsFreshData,
    fallback: warnings.length > 0,
  });

  return { plan, warnings, modelCalls: raw ? 1 : 0 };
}

/* ─── 2. Search ───────────────────────────────────────────────────────────── */

export interface SearchResult {
  subQuestion: string;
  hits: SourceHit[];
  warnings: string[];
  searches: number;
}

/** One sub-question, all of its queries, deduplicated into one ranked list. */
export async function searchPhase(
  input: { subQuestion: SubQuestion; limit: number },
  deps: ResearchDeps,
): Promise<SearchResult> {
  const warnings: string[] = [];
  const collected: SourceHit[] = [];
  let searches = 0;

  for (const query of input.subQuestion.queries.slice(0, 2)) {
    try {
      const hits = await deps.search(query, input.limit);
      searches++;
      collected.push(...hits);
    } catch (error) {
      // One dead provider should not cost the whole angle.
      warnings.push(`Search "${query}" failed: ${describeError(error)}`);
    }
  }

  const ranked = rankSources(collected, input.subQuestion.question, input.limit * 2);
  deps.log?.('search', { query: input.subQuestion.question, hits: ranked.length, searches });

  return { subQuestion: input.subQuestion.question, hits: ranked, warnings, searches };
}

/* ─── 3. Read ─────────────────────────────────────────────────────────────── */

export interface ReadResult {
  url: string;
  subQuestion: string;
  page: PageRead;
  warnings: string[];
}

export async function readPhase(
  input: { url: string; subQuestion: string },
  deps: ResearchDeps,
): Promise<ReadResult> {
  try {
    const page = await deps.readPage(input.url);
    const warnings = isReadablePage(page) ? [] : [`Could not read ${input.url}${page.error ? `: ${page.error}` : ''}`];
    return { ...input, page, warnings };
  } catch (error) {
    return {
      ...input,
      page: { url: input.url, text: '', error: describeError(error) },
      warnings: [`Could not read ${input.url}: ${describeError(error)}`],
    };
  }
}

/**
 * Pick which URLs to read, spreading the budget across the sub-questions.
 *
 * Round-robin rather than "best six overall": the best-ranked results across
 * different angles are usually the same two encyclopaedia pages, and a report
 * built from those six times is a summary of one page.
 */
export function selectPages(
  perQuestion: Array<{ subQuestion: string; hits: SourceHit[] }>,
  budget: DepthBudget,
): Array<{ url: string; subQuestion: string; title: string }> {
  const chosen: Array<{ url: string; subQuestion: string; title: string }> = [];
  const seen = new Set<string>();
  let round = 0;

  while (chosen.length < budget.pagesToRead) {
    let added = false;

    for (const entry of perQuestion) {
      if (chosen.length >= budget.pagesToRead) break;
      const hit = entry.hits[round];
      if (!hit) continue;

      const key = canonicalUrl(hit.url);
      if (seen.has(key)) continue;
      seen.add(key);
      chosen.push({ url: hit.url, subQuestion: entry.subQuestion, title: hit.title });
      added = true;
    }

    if (!added) break;
    round++;
  }

  return chosen;
}

/* ─── 4. Extract ──────────────────────────────────────────────────────────── */

export interface ExtractResult {
  claims: Claim[];
  dropped: number;
  warnings: string[];
  modelCalls: number;
}

/**
 * Ask one page what it claims, then keep only what it actually says.
 *
 * `dropped` is the number of claims the model offered whose quote could not be
 * found in the page. It is reported rather than swallowed: a run that drops eight
 * of nine claims is telling you the extraction is failing, and a report that
 * quietly omitted that number would look healthier than the run was.
 */
export async function extractPhase(
  input: { page: PageRead; subQuestion: string; maxChars: number },
  deps: ResearchDeps,
): Promise<ExtractResult> {
  const warnings: string[] = [];
  const text = clampText(input.page.text, input.maxChars);

  if (!isReadablePage({ ...input.page, text })) {
    return { claims: [], dropped: 0, warnings: [], modelCalls: 0 };
  }

  const excerpts = candidateQuotes({ ...input.page, text }, input.subQuestion, 14);
  if (excerpts.length === 0) {
    return { claims: [], dropped: 0, warnings: [], modelCalls: 0 };
  }

  let raw = '';
  try {
    const completion = await deps.model(extractPrompt(input.subQuestion, input.page.title ?? input.page.url, excerpts), {
      system: 'You extract claims with verbatim quotes. You answer with JSON only.',
      maxTokens: 1_000,
      temperature: 0.1,
    });
    raw = completion.text;
  } catch (error) {
    return { claims: [], dropped: 0, warnings: [`Claim extraction failed for ${input.page.url}: ${describeError(error)}`], modelCalls: 0 };
  }

  const candidates = parseClaimCandidates(raw);
  const claims: Claim[] = [];
  let dropped = 0;

  for (const candidate of candidates) {
    const admitted = admitClaim({
      // Renumbered to `c1…cN` by the verify step; ids only need to be unique
      // within this page until then.
      id: `p${claims.length}`,
      text: candidate.text,
      quote: candidate.quote,
      sourceUrl: input.page.url,
      subQuestion: input.subQuestion,
      sourceText: text,
    });

    if (admitted) claims.push(admitted);
    else dropped++;
  }

  if (dropped > 0) {
    warnings.push(
      `Dropped ${dropped} claim${dropped === 1 ? '' : 's'} from ${input.page.url}: the quoted text was not in the page.`,
    );
  }

  return { claims, dropped, warnings, modelCalls: 1 };
}

/* ─── 5. Verify ───────────────────────────────────────────────────────────── */

export interface VerifyResult {
  claims: VerifiedClaim[];
  warnings: string[];
}

/** Group, renumber, and label each claim by the evidence behind it. */
export async function verifyPhase(input: { claims: Claim[] }): Promise<VerifyResult> {
  const renumbered = input.claims.map((claim, index) => ({ ...claim, id: `c${index + 1}` }));
  const verified = verifyClaims(renumbered);

  const conflicted = verified.filter(claim => claim.status === 'conflicted').length;
  const warnings =
    conflicted > 0
      ? [`${conflicted} claim${conflicted === 1 ? '' : 's'} are disputed between sources; the report marks them.`]
      : [];

  return {
    // Most-supported first: the writer sees the strongest evidence before the
    // weakest, and the prompt's ordering nudges it to lead with settled facts.
    claims: verified.sort((a, b) => {
      const rank = { corroborated: 0, 'single-source': 1, conflicted: 2 } as const;
      return rank[a.status] - rank[b.status] || b.support - a.support;
    }),
    warnings,
  };
}

/* ─── 6. Synthesise ───────────────────────────────────────────────────────── */

export interface SynthesiseResult {
  sections: ReportSection[];
  warnings: string[];
  modelCalls: number;
}

export async function synthesisePhase(
  input: { plan: ResearchPlan; claims: VerifiedClaim[]; language?: string },
  deps: ResearchDeps,
): Promise<SynthesiseResult> {
  if (input.claims.length === 0) {
    throw new ResearchError(
      'NO_EVIDENCE',
      'No claim survived verification against its source, so there is nothing to write from.',
      { details: { plan: input.plan.question } },
    );
  }

  const known = new Set(input.claims.map(claim => claim.id));
  const prompt = synthesisPrompt(input.plan, input.claims, input.language);

  let raw = '';
  const warnings: string[] = [];
  try {
    const completion = await deps.model(prompt, {
      system: 'You write reports from supplied claims. You never add facts. You answer with JSON only.',
      maxTokens: 2_400,
      temperature: 0.3,
    });
    raw = completion.text;
  } catch (error) {
    warnings.push(`Synthesis failed (${describeError(error)}); the report lists the verified claims instead.`);
  }

  let sections: ReportSection[] = [];
  if (raw) {
    try {
      sections = parseSections(raw);
    } catch (error) {
      sections = proseFallbackSections(raw);
      if (sections.length === 0) {
        warnings.push(`The synthesis reply was not usable (${describeError(error)}).`);
      } else {
        warnings.push('The synthesis reply was not valid JSON; its prose was kept and its citations dropped.');
      }
    }
  }

  if (sections.length === 0) {
    // Last resort: the claims themselves, one bullet each, all cited. Ugly and
    // honest beats a confident paragraph with nothing behind it.
    sections = [
      {
        heading: 'Verified findings',
        body: input.claims
          .slice(0, 12)
          .map(claim => `- ${stripUrls(claim.text)} {{${claim.id}}}`)
          .join('\n'),
        claimIds: input.claims.slice(0, 12).map(claim => claim.id),
      },
    ];
    warnings.push('No synthesis was possible; the report lists verified claims without narrative.');
  }

  // Any marker pointing at a claim that does not exist is removed now, so the
  // renderer can never invent a citation number for it.
  const cleaned = sections.map(section => ({
    ...section,
    claimIds: section.claimIds.filter(id => known.has(id)),
    body: section.body
      .replace(/\{\{([^}]+)\}\}/g, (match, inner: string) => {
        const ids = inner
          .split(/[,\s]+/)
          .map(id => id.trim().toLowerCase())
          .filter(id => known.has(id));
        return ids.length > 0 ? `{{${ids.join(',')}}}` : '';
      })
      // A dropped marker can leave "exists ." behind.
      .replace(/\s+([.,;:])/g, '$1'),
  }));

  return { sections: cleaned, warnings, modelCalls: raw ? 1 : 0 };
}

/* ─── 7. Assemble ─────────────────────────────────────────────────────────── */

export interface AssembleInput {
  request: ResearchRequest;
  plan: ResearchPlan;
  claims: VerifiedClaim[];
  sections: ReportSection[];
  pages: PageRead[];
  warnings: string[];
  /** Counted by the flow, which is the only place that sees every step. */
  stats: { searches: number; pagesRead: number; pagesFailed: number; claimsExtracted: number; claimsDropped: number; modelCalls: number };
  startedAt: number;
}

export async function assemblePhase(input: AssembleInput, deps: ResearchDeps): Promise<ResearchReport> {
  const byId = new Map<string, VerifiedClaim>(input.claims.map(claim => [claim.id, claim]));
  const citations: Citation[] = [];
  const citationIndex = new Map<string, number>();

  const cited = (url: string, claim: VerifiedClaim): number => {
    const existing = citationIndex.get(url);
    if (existing !== undefined) return existing;

    const page = input.pages.find(entry => entry.url === url || canonicalUrl(entry.url) === canonicalUrl(url));
    const index = citations.length + 1;
    citations.push({ index, title: page?.title ?? claim.quote.slice(0, 60), url, via: page?.via });
    citationIndex.set(url, index);
    return index;
  };

  // Number claims in the order they are first cited, so numbering is stable and
  // a reader can follow it top to bottom.
  const sections: ReportSection[] = input.sections.map(section => ({
    ...section,
    body: section.body.replace(/\{\{([^}]+)\}\}/g, (_match, inner: string) => {
      const numbers = [...new Set(
        inner
          .split(/[,\s]+/)
          .map(id => id.trim().toLowerCase())
          .map(id => byId.get(id))
          .filter((claim): claim is VerifiedClaim => Boolean(claim))
          .map(claim => cited(claim.sourceUrl, claim)),
      )].sort((a, b) => a - b);

      return numbers.map(number => `[${number}]`).join('');
    }),
  }));

  const uncertainties = input.claims
    .filter(claim => claim.status !== 'corroborated')
    .slice(0, 8)
    .map(claim => {
      if (claim.status === 'conflicted' && claim.conflict) {
        return `Disputed: "${clip(claim.text, 180)}" — one source says "${clip(claim.quote)}", another "${clip(claim.conflict.quote)}".`;
      }
      return `Single source only: "${clip(claim.text, 180)}" (${hostOf(claim.sourceUrl)}).`;
    });

  const stats: ResearchStats = {
    ...input.stats,
    claimsCorroborated: input.claims.filter(claim => claim.status === 'corroborated').length,
    claimsConflicted: input.claims.filter(claim => claim.status === 'conflicted').length,
    elapsedMs: Math.max(0, deps.now().getTime() - input.startedAt),
  };

  const report: ResearchReport = {
    question: input.request.question,
    intent: input.plan.intent,
    depth: input.request.depth,
    ...(input.request.language ? { language: input.request.language } : {}),
    markdown: '',
    sections,
    citations,
    uncertainties,
    warnings: [...new Set(input.warnings)],
    stats,
    completedAt: deps.now().toISOString(),
  };

  report.markdown = renderReport(report, input.plan.caveats);
  deps.log?.('assemble', { citations: citations.length, warnings: report.warnings.length, elapsedMs: stats.elapsedMs });
  return report;
}

function clip(text: string, length = 120): string {
  return text.length <= length ? text : `${text.slice(0, length - 1)}…`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/* ─── Small shared helpers ────────────────────────────────────────────────── */

/** Claim ids that a renderer will turn into citation numbers, for tests and stats. */
export function citationIdsIn(sections: ReportSection[]): string[] {
  return [...new Set(sections.flatMap(section => section.claimIds))];
}

/** Whether every citation marker in a body points at a real claim. Used by tests. */
export function bodyIsBoundToClaims(body: string, claimIds: Set<string>): boolean {
  const markers = [...body.matchAll(/\{\{([^}]+)\}\}/g)].flatMap(match =>
    match[1].split(/[,\s]+/).map(id => id.trim().toLowerCase()),
  );
  return markers.length > 0 && markers.every(id => claimIds.has(id));
}

/** True when a quote in the report is verbatim from a page it cites. Exported for tests. */
export function quoteIsGrounded(report: ResearchReport, pages: PageRead[], quote: string, url: string): boolean {
  const page = pages.find(entry => canonicalUrl(entry.url) === canonicalUrl(url));
  if (!page) return false;
  return quoteAppearsIn(page.text, quote);
}
