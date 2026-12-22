/**
 * The vocabulary of a research run.
 *
 * Every type here has to survive a round trip through JSON, because each one is
 * handed back and forth between Render and this process (step outputs, task
 * arguments). No `Date`, no class instances, no `undefined` in a position that
 * matters — `undefined` disappears through JSON and a missing field is a bug that
 * only shows up on replay.
 */

/** How much work a run is allowed to do. Chosen by the person asking. */
export type ResearchDepth = 'quick' | 'standard' | 'deep';

export interface ResearchRequest {
  /** The question, as asked. Capped before it reaches a model. */
  question: string;
  depth: ResearchDepth;
  /** ISO-639-1 when the person asked for a specific language. */
  language?: string;
  /** Free-form date or period the question is anchored to ("2026", "last week"). */
  timeframe?: string;
}

/** A single source, as the backend's search returned it. */
export interface SourceHit {
  url: string;
  title: string;
  snippet?: string;
  provider?: string;
}

/** A fetched page. `text` is the readable body, already capped. */
export interface PageRead {
  url: string;
  title?: string;
  text: string;
  via?: string;
  /** Set when the reader refused or failed; `text` is then empty. */
  error?: string;
}

/** One sub-question the plan produced. */
export interface SubQuestion {
  question: string;
  /** Why it matters — kept so the report can explain its own structure. */
  why: string;
  /** Search queries that should answer it. */
  queries: string[];
}

export interface ResearchPlan {
  question: string;
  depth: ResearchDepth;
  /** What the run intends to establish, in one line. */
  intent: string;
  subQuestions: SubQuestion[];
  /** True when the answer depends on recent events and recency must be forced. */
  needsFreshData: boolean;
  /** Anything the planner could not resolve and the report should admit. */
  caveats: string[];
}

/**
 * A claim that survived extraction, with the quote that supports it.
 *
 * The quote is the point. A claim is only admitted to the report if `quote`
 * appears in `sourceText` after whitespace normalisation — see
 * `evidence.ts`. That one check is what stops a model from inventing a
 * citation, and it is why the report can be trusted more than the model's
 * prose.
 */
export interface Claim {
  id: string;
  /** The claim, stated plainly. */
  text: string;
  /** Verbatim excerpt from the source that supports it. */
  quote: string;
  sourceUrl: string;
  subQuestion: string;
  /** Numbers that appear in the claim, parsed out for cross-source checking. */
  numbers: string[];
}

/** A claim paired with what the other sources say about it. */
export interface VerifiedClaim extends Claim {
  /** How many distinct sources support it. */
  support: number;
  /** Other source URLs that support it. */
  corroboratedBy: string[];
  /** Another source stating a different value for the same number. */
  conflict?: { sourceUrl: string; quote: string };
  status: 'corroborated' | 'single-source' | 'conflicted';
}

export interface ReportSection {
  heading: string;
  /** Markdown body, with `[n]` markers that map to `citations[].index`. */
  body: string;
  claimIds: string[];
}

export interface Citation {
  index: number;
  title: string;
  url: string;
  /** Which reader produced the text this citation stands on. */
  via?: string;
}

export interface ResearchStats {
  searches: number;
  pagesRead: number;
  pagesFailed: number;
  claimsExtracted: number;
  claimsDropped: number;
  claimsCorroborated: number;
  claimsConflicted: number;
  modelCalls: number;
  elapsedMs: number;
}

export interface ResearchReport {
  question: string;
  intent: string;
  depth: ResearchDepth;
  language?: string;
  /** Markdown. Rendered from structured sections, never returned by a model. */
  markdown: string;
  sections: ReportSection[];
  citations: Citation[];
  /** Claims that did not survive: a single source, or a contradiction. */
  uncertainties: string[];
  /** What went wrong and what it cost the answer. Never hidden. */
  warnings: string[];
  stats: ResearchStats;
  /** When the run finished, ISO-8601. Set inside a step, never read outside one. */
  completedAt: string;
}

/**
 * Everything a phase needs from the outside world.
 *
 * Injected rather than imported so the whole pipeline can be exercised with
 * fakes — no network, no model, no Render — which is the only way to test
 * "the report never cites a source it did not read" as an assertion instead of a
 * hope.
 */
export interface ResearchDeps {
  /** One prompt in, one completion out. */
  model(
    prompt: string,
    options?: { system?: string; maxTokens?: number; temperature?: number },
  ): Promise<{ text: string; modelUsed?: string }>;
  /** Ranked sources for a query. */
  search(query: string, limit: number): Promise<SourceHit[]>;
  /** Readable text of one URL, through the backend's guarded reader. */
  readPage(url: string): Promise<PageRead>;
  /** Injectable clock, so `completedAt` is deterministic in tests. */
  now(): Date;
  /** Progress line. Goes to the Render log; never affects the result. */
  log?(event: string, data?: Record<string, unknown>): void;
}

/** How much of everything each depth is allowed. */
export interface DepthBudget {
  subQuestions: number;
  resultsPerQuery: number;
  pagesToRead: number;
  /** Hard ceiling on model calls for the whole run. */
  maxModelCalls: number;
  /** Characters of page text handed to extraction per page. */
  maxCharsPerPage: number;
}

export const DEPTH_BUDGETS: Record<ResearchDepth, DepthBudget> = {
  /*
   * `quick` is a real answer in one round trip: two angles, three pages, and a
   * short brief. It is the default because most questions do not need more, and
   * a run that spends $0.20 of model budget to answer "what is the capital of
   * Peru" is a design failure, not thoroughness.
   */
  quick: { subQuestions: 2, resultsPerQuery: 4, pagesToRead: 3, maxModelCalls: 5, maxCharsPerPage: 6_000 },
  standard: { subQuestions: 4, resultsPerQuery: 5, pagesToRead: 7, maxModelCalls: 10, maxCharsPerPage: 8_000 },
  /*
   * `deep` is bounded by what a run can afford, not by ambition: six angles, ten
   * pages, twelve model calls. Past that the marginal page stops changing the
   * answer and starts costing money.
   */
  deep: { subQuestions: 6, resultsPerQuery: 6, pagesToRead: 10, maxModelCalls: 14, maxCharsPerPage: 10_000 },
};
