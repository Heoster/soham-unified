/**
 * Text handling for evidence, with no dependencies and no I/O.
 *
 * Everything in here exists to answer one question exactly: **does this quote
 * actually appear in the page we fetched?** If the answer is "probably", the
 * whole citation layer is decoration. So the matching is deliberately literal:
 * cases, whitespace, curly quotes and markdown emphasis are normalised; nothing
 * else is. A model that paraphrases a sentence instead of quoting it fails, and
 * that is the intended behaviour.
 */

/** Collapse all whitespace runs, trim, and normalise the punctuation models vary. */
export function normaliseText(input: string): string {
  return input
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/** Normalised, case-folded, markdown-stripped form used for containment tests. */
function comparable(input: string): string {
  return normaliseText(input)
    .toLowerCase()
    // Markdown emphasis and inline code would otherwise make a verbatim quote
    // fail just because the page rendered it as `**bold**`.
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Does `quote` appear in `source`?
 *
 * An ellipsis in the quote means "these parts, in this order" — a model that
 * joins two sentences it found is still quoting, one that invents the join is
 * not. Each part must appear, and the parts must appear in order.
 */
export function quoteAppearsIn(source: string, quote: string): boolean {
  const haystack = comparable(source);
  if (!haystack) return false;

  const parts = comparable(quote)
    .split(/\.\.\.|\u2026/)
    .map(part => part.trim())
    .filter(part => part.length >= 8);

  if (parts.length === 0) return false;
  if (parts.length === 1) return haystack.includes(parts[0]);

  let cursor = 0;
  for (const part of parts) {
    const at = haystack.indexOf(part, cursor);
    if (at === -1) return false;
    cursor = at + part.length;
  }
  return true;
}

/**
 * Numbers in a claim, normalised so `1,200` and `1200` compare equal.
 *
 * Only numbers that could plausibly be checked against another source are kept: a
 * percentage, a currency amount, a decimal, a measurement suffix, or a count of a
 * hundred or more. "2 sources" and "4 were retracted" are not facts that need
 * cross-checking, and treating them as such produces false conflicts — a report
 * that says two sources disagree when they merely used different words is worse
 * than one that says nothing.
 */

/** Suffixes that make a small number a measurement worth checking. */
const KNOWN_UNITS = new Set([
  '%', 'pp', 'x', 'km', 'kg', 'mg', 'ml', 'gb', 'mb', 'tb', 'ms', 'kw', 'mw', 'gw', 'hz',
  'bn', 'mn', 'tn', 'billion', 'million', 'trillion', 'thousand', 'crore', 'lakh', 'bps',
]);

export function extractNumbers(input: string): string[] {
  const found = new Set<string>();
  const pattern = /([$€£₹]\s*)?(\d[\d,]*(?:\.\d+)?)\s*([%a-zA-Z]{0,16})/g;

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input)) !== null) {
    const currency = Boolean(match[1]);
    const raw = match[2].replace(/,/g, '');
    if (!raw) continue;

    const unit = match[3].toLowerCase();
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;

    const hasDecimal = raw.includes('.');
    const unitIsMeaningful = unit === '%' || KNOWN_UNITS.has(unit);
    const significant = currency || unitIsMeaningful || hasDecimal || value >= 100;
    if (!significant) continue;

    // `%` attaches to the number ("12.4%"); words need a space ("1200 points").
    const suffix = unitIsMeaningful ? (unit === '%' ? '%' : unit) : '';
    found.add(unit === '%' ? `${raw}%` : suffix ? `${raw} ${suffix}` : raw);
  }

  return [...found];
}

/** Sentences long enough to be worth quoting, in order. */
export function splitSentences(input: string): string[] {
  return normaliseText(input)
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])|\n{2,}/)
    .map(sentence => sentence.trim())
    .filter(sentence => sentence.length >= 40 && sentence.length <= 600);
}

/** Lowercase word tokens, for overlap scoring. Stops words are dropped. */
const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'then', 'than', 'that', 'this', 'these', 'those',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'to', 'of', 'in', 'on', 'for', 'with',
  'by', 'as', 'at', 'from', 'it', 'its', 'their', 'they', 'them', 'we', 'our', 'you', 'your',
  'what', 'which', 'who', 'whom', 'how', 'why', 'when', 'where', 'do', 'does', 'did', 'has',
  'have', 'had', 'can', 'could', 'should', 'would', 'will', 'about', 'into', 'over', 'after',
  'more', 'most', 'some', 'such', 'also', 'not', 'no', 'yes', 'there', 'here',
]);

export function tokens(input: string): string[] {
  return comparable(input)
    .replace(/[^\p{L}\p{N}\s%]/gu, ' ')
    .split(/\s+/)
    .filter(token => token.length > 2 && !STOP_WORDS.has(token));
}

/** Jaccard overlap of two token sets, 0..1. */
export function tokenOverlap(a: string, b: string): number {
  const left = new Set(tokens(a));
  const right = new Set(tokens(b));
  if (left.size === 0 || right.size === 0) return 0;

  let shared = 0;
  for (const token of left) if (right.has(token)) shared++;
  return shared / (left.size + right.size - shared);
}

/** Keep the head of a page, cut on a sentence boundary so a quote is not split. */
export function clampText(input: string, maxChars: number): string {
  const text = normaliseText(input);
  if (text.length <= maxChars) return text;

  const slice = text.slice(0, maxChars);

  // Prefer a sentence or paragraph boundary; fall back to the last space so the
  // text never ends mid-word (a half word can break a quote that would otherwise
  // have matched).
  const boundary = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('\n'));
  if (boundary > maxChars * 0.5) return slice.slice(0, boundary + 1).trim();

  const space = slice.lastIndexOf(' ');
  return (space > maxChars * 0.5 ? slice.slice(0, space) : slice).trim();
}

/** First JSON object or array found in a model reply, or null. */
export function extractJson<T = unknown>(raw: string): T | null {
  const trimmed = raw.trim();

  const direct = tryParse<T>(trimmed);
  if (direct !== null) return direct;

  // ```json … ``` fences are the most common wrapper.
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    const parsed = tryParse<T>(fenced[1].trim());
    if (parsed !== null) return parsed;
  }

  // Otherwise take the outermost balanced object/array.
  for (const [open, close] of [['{', '}'], ['[', ']']] as const) {
    const start = trimmed.indexOf(open);
    const end = trimmed.lastIndexOf(close);
    if (start !== -1 && end > start) {
      const parsed = tryParse<T>(trimmed.slice(start, end + 1));
      if (parsed !== null) return parsed;
    }
  }

  return null;
}

function tryParse<T>(input: string): T | null {
  if (!input) return null;
  try {
    return JSON.parse(input) as T;
  } catch {
    return null;
  }
}

/** Strip anything that looks like a URL, for text a model must not invent links in. */
export function stripUrls(input: string): string {
  return input
    .replace(/https?:\/\/[^\s)\]]+/gi, '')
    .replace(/\bwww\.[^\s)\]]+/gi, '')
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    // Removing a URL can leave "see also ." behind.
    .replace(/\s+([.,;:])/g, '$1')
    .trim();
}
