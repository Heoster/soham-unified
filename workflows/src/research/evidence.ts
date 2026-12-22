/**
 * Claims, and the check that decides whether they are allowed into a report.
 *
 * ── The rule ────────────────────────────────────────────────────────────────
 *
 * A claim enters the report only if the quote attached to it appears in the page
 * we fetched, from the URL we cite. No quote, no claim. That is the whole
 * contract, and it is enforced here, in code, after the model has spoken — not
 * asked for in a prompt and hoped for.
 *
 * ── Why it is worth the trouble ─────────────────────────────────────────────
 *
 * A retrieval-augmented answer usually fails in one of two ways: it cites a page
 * that does not say what it claims (miscitation), or it states something no page
 * said and attaches the nearest link (fabrication). Both look identical to a
 * reader, and both are invisible in a log that only records "search succeeded".
 * Checking the quote catches both, because a fabricated claim has nothing to
 * quote and a miscited one quotes text that is not there.
 *
 * What it does *not* catch: a page that is itself wrong. A confidently wrong
 * source, quoted accurately, passes. That is why corroboration exists below —
 * two independent sources saying the same thing is a different kind of evidence
 * from one, and the report says which it has.
 */

import type { Claim, PageRead, SourceHit, VerifiedClaim } from './types';
import { extractNumbers, quoteAppearsIn, tokenOverlap } from './text';

/** Two claims are "the same claim" above this token overlap. */
const SAME_CLAIM_THRESHOLD = 0.55;

/**
 * Build a claim, or return null when the quote cannot be found.
 *
 * The returned `numbers` are parsed from the claim text, not the quote: a model
 * that inflates "about 40%" to "roughly 60%" while quoting the original sentence
 * is exactly the failure this catches downstream, when another source states the
 * same fact with a different value.
 */
export function admitClaim(candidate: {
  id: string;
  text: string;
  quote: string;
  sourceUrl: string;
  subQuestion: string;
  sourceText: string;
}): Claim | null {
  const text = candidate.text.trim();
  const quote = candidate.quote.trim();

  if (text.length < 12 || quote.length < 12) return null;
  if (!quoteAppearsIn(candidate.sourceText, quote)) return null;

  return {
    id: candidate.id,
    text,
    quote,
    sourceUrl: candidate.sourceUrl,
    subQuestion: candidate.subQuestion,
    numbers: extractNumbers(text),
  };
}

/**
 * Pick the pages worth reading and the URLs worth citing.
 *
 * Deduplicates by URL (search providers happily return the same page from three
 * engines), drops obvious non-articles, and prefers results whose snippet shares
 * vocabulary with the sub-question — a cheap relevance filter that saves both a
 * fetch and a model call.
 */
export function rankSources(hits: SourceHit[], subQuestion: string, limit: number): SourceHit[] {
  const seen = new Set<string>();
  const scored: Array<{ hit: SourceHit; score: number }> = [];

  for (const hit of hits) {
    if (!hit?.url || !/^https?:\/\//i.test(hit.url)) continue;
    const key = canonicalUrl(hit.url);
    if (seen.has(key)) continue;
    seen.add(key);

    // A PDF or a video thumbnail is not readable as prose by the reader we use.
    if (/\.(pdf|zip|png|jpe?g|gif|mp4|mp3|webm)(\?|$)/i.test(hit.url)) continue;

    const relevance = tokenOverlap(`${hit.title} ${hit.snippet ?? ''}`, subQuestion);
    scored.push({ hit, score: relevance });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(entry => entry.hit);
}

/** URL identity for dedupe: scheme, host and path, without query or fragment. */
export function canonicalUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.replace(/^www\./i, '').toLowerCase()}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

/**
 * Group the same claim made by different sources, and decide what kind of
 * evidence it is.
 *
 * `corroborated` — at least two sources, and no source disagrees on a number.
 * `single-source` — one source. Kept, but labelled; a report that presents this
 *   as settled fact is lying by omission.
 * `conflicted` — another source states a different value for the same fact.
 *   Kept only to be reported as a disagreement, never as the answer.
 */
export function verifyClaims(claims: Claim[]): VerifiedClaim[] {
  const groups: Claim[][] = [];

  for (const claim of claims) {
    const group = groups.find(candidate => tokenOverlap(candidate[0].text, claim.text) >= SAME_CLAIM_THRESHOLD);
    if (group) group.push(claim);
    else groups.push([claim]);
  }

  const results: VerifiedClaim[] = [];

  for (const group of groups) {
    const distinctSources = [...new Set(group.map(claim => claim.sourceUrl))];
    const primary = group[0];

    let conflict: { sourceUrl: string; quote: string } | undefined;
    for (const other of group.slice(1)) {
      if (other.sourceUrl === primary.sourceUrl) continue;
      if (numbersDisagree(primary, other)) {
        conflict = { sourceUrl: other.sourceUrl, quote: other.quote };
        break;
      }
    }

    results.push({
      ...primary,
      support: distinctSources.length,
      corroboratedBy: distinctSources.filter(url => url !== primary.sourceUrl),
      ...(conflict ? { conflict } : {}),
      status: conflict ? 'conflicted' : distinctSources.length > 1 ? 'corroborated' : 'single-source',
    });
  }

  return results;
}

/** Same fact, different number — the signature of a contradiction. */
function numbersDisagree(a: Claim, b: Claim): boolean {
  if (a.numbers.length === 0 || b.numbers.length === 0) return false;

  // Compare the numeric parts only; units get reworded ("per cent" vs "%").
  const values = (claim: Claim) => claim.numbers.map(normaliseNumber).filter(Boolean);
  const left = new Set(values(a));
  const right = new Set(values(b));

  if (left.size === 0 || right.size === 0) return false;
  for (const value of left) if (!right.has(value)) return true;
  return false;
}

function normaliseNumber(raw: string): string {
  const value = Number(raw.split(' ')[0].replace(/,/g, ''));
  if (!Number.isFinite(value)) return '';
  // 3 and 3.0 are the same number; 3.1 and 3.2 are not.
  return String(Math.round(value * 100) / 100);
}

/** A page is only worth extracting from if there is prose in it. */
export function isReadablePage(page: PageRead): boolean {
  return !page.error && page.text.trim().length >= 200;
}

/**
 * Which sentences of a page are candidates for quoting.
 *
 * Used to give the extraction model a shortlist instead of a wall of text: it
 * keeps prompts small (cheaper, and inside context windows) and keeps the model
 * anchored to text that is actually there.
 */
export function candidateQuotes(page: PageRead, subQuestion: string, limit = 12): string[] {
  const blocks = page.text
    .split(/\n{1,}/)
    .map(block => block.trim())
    .filter(block => block.length >= 40);

  const relevant = blocks
    .map(block => ({ block, score: tokenOverlap(block, subQuestion) }))
    .filter(entry => entry.score > 0.03)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(entry => entry.block);

  if (relevant.length > 0) return relevant;

  /*
   * Nothing on the page shares vocabulary with the sub-question. That is often a
   * synonym ("costs" vs "prices") rather than irrelevance, and returning nothing
   * would silently discard a page that may hold the answer — the run would report
   * "no evidence" while a usable source sat in its cache. So fall back to the
   * opening blocks and let the extraction model decide; it returns zero claims
   * when the page really is off-topic, and that costs one model call rather than a
   * wrong answer.
   */
  return blocks.slice(0, Math.min(limit, 4));
}
