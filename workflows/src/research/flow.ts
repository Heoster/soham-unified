/**
 * The durable orchestration: what a run does, in what order, and on whose compute.
 *
 * ── The division of labour ──────────────────────────────────────────────────
 *
 * `ctx.step` runs a function **inside this process**, and its result is recorded.
 * `ctx.invoke` starts a **separate run** on its own instance and waits for it.
 * Both are durable; only the second survives losing this machine while it waits,
 * and only the second gets its own retry policy.
 *
 * So the split follows the cost of failure:
 *
 *   search / read / extract   → tasks (`invoke`), because each one is a slow
 *                               third-party call that can fail alone, and a run
 *                               that already read nine pages should not lose them
 *                               because the tenth timed out.
 *   plan / verify / assemble  → steps, because they are local, fast, and cheap to
 *                               replay. `verify` and `assemble` are pure
 *                               functions of earlier results; running them again
 *                               costs nothing and produces the same answer.
 *
 * ── What is deliberately not parallel ───────────────────────────────────────
 *
 * `Promise.all` over `ctx.step` is unsupported by the SDK, and inline steps run
 * one at a time anyway. Fan-out therefore goes through `invoke`, which is the
 * mechanism built for it: each search and each page read gets its own run.
 */

import { ResearchError } from '../errors';
import type { Claim, PageRead, ResearchDeps, ResearchReport, ResearchRequest, SourceHit, SubQuestion } from './types';
import { DEPTH_BUDGETS } from './types';
import { MAX_FANOUT, assemblePhase, extractPhase, planPhase, readPhase, searchPhase, selectPages, synthesisePhase, verifyPhase } from './phases';
import { isReadablePage } from './evidence';
import type { SearchResult, ReadResult, ExtractResult, VerifyResult, SynthesiseResult, PlanResult } from './phases';

/* ─── Structural view of what Render hands a flow ─────────────────────────── */

/**
 * A registered task or flow, as far as this file is concerned.
 *
 * `any` is deliberate. The SDK gives a task's function a `TaskContext` and a
 * flow's a `FlowContext`, and this file never calls either — it only hands the
 * definition back to `ctx.invoke`. Typing the context here would force a cast at
 * every call site for no gain.
 */
export interface InvokableTask {
  readonly name: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly func: (...args: any[]) => any;
}

/**
 * The two calls this orchestration needs from a `FlowContext`.
 *
 * Narrowed to two members on purpose: the flow below can then be driven by a
 * fake context in tests, which is the only way to assert the ordering, the
 * budgets and the fan-out without a Render account.
 */
export interface StepOptions {
  retry?: { maxRetries: number; waitDurationMs: number; backoffScaling?: number };
}

export interface DurableContext {
  step<T>(name: string, fn: () => T | Promise<T>, options?: StepOptions): Promise<T>;
  invoke<T = unknown>(target: InvokableTask, ...args: unknown[]): Promise<T>;
}

/** Arguments to the `searchSources` task. */
export interface SearchTaskInput {
  subQuestion: SubQuestion;
  limit: number;
}

/** Arguments to the `readSource` task. */
export interface ReadTaskInput {
  url: string;
  subQuestion: string;
}

/** Arguments to the `extractClaims` task. */
export interface ExtractTaskInput {
  page: PageRead;
  subQuestion: string;
  maxChars: number;
}

/** The task definitions, injected so the flow works with real ones or test doubles. */
export interface ResearchTasks {
  search: InvokableTask;
  read: InvokableTask;
  extract: InvokableTask;
}

/* ─── Validation ─────────────────────────────────────────────────────────── */

const MAX_QUESTION_CHARS = 1_000;

export function normaliseRequest(input: unknown): ResearchRequest {
  const raw = (input ?? {}) as unknown as Record<string, unknown>;

  // Render passes a task's input as given. A caller that passes a string where
  // an object belongs should get a clear rejection, not a run that half-works.
  const source = typeof input === 'string' ? { question: input as string } : raw;

  const question = typeof source.question === 'string' ? source.question.replace(/\s+/g, ' ').trim() : '';
  if (question.length < 8) {
    throw new ResearchError('BAD_REQUEST', 'A question of at least 8 characters is required.', {
      details: { received: typeof source.question },
    });
  }
  if (question.length > MAX_QUESTION_CHARS) {
    throw new ResearchError('BAD_REQUEST', `The question is longer than ${MAX_QUESTION_CHARS} characters.`, {
      details: { length: question.length },
    });
  }

  const depthRaw = typeof source.depth === 'string' ? source.depth.toLowerCase() : 'standard';
  const depth = depthRaw === 'quick' || depthRaw === 'deep' ? depthRaw : 'standard';

  const language = typeof source.language === 'string' && /^[a-zA-Z]{2}(-[a-zA-Z]{2,4})?$/.test(source.language)
    ? source.language.toLowerCase()
    : undefined;

  const timeframe = typeof source.timeframe === 'string' ? source.timeframe.slice(0, 100).trim() : undefined;

  return {
    question,
    depth,
    ...(language ? { language } : {}),
    ...(timeframe ? { timeframe } : {}),
  };
}

/* ─── The deep research flow ─────────────────────────────────────────────── */

/**
 * Research a question, durably.
 *
 * Deterministic by construction: every call that touches the outside world is
 * inside a step or a task, and the code between them only reads the results. A
 * replay after a crash re-enters at the top and gets the recorded answers back.
 */
export async function runDeepResearch(
  ctx: DurableContext,
  tasks: ResearchTasks,
  deps: ResearchDeps,
  input: unknown,
): Promise<ResearchReport> {
  const request = normaliseRequest(input);
  const budget = DEPTH_BUDGETS[request.depth];
  const startedAt = deps.now().getTime();

  const warnings: string[] = [];
  let searches = 0;
  let modelCalls = 0;

  /* 1. Plan ─────────────────────────────────────────────────────────────── */
  // Model calls inside a step are retried here rather than by the task layer: the
  // step replays cheaply, and one extra attempt is worth it when the alternative is
  // a whole run failing on a single 502.
  const planned = await ctx.step<PlanResult>('plan', () => planPhase(request, deps), {
    retry: { maxRetries: 1, waitDurationMs: 2_000 },
  });
  warnings.push(...planned.warnings);
  modelCalls += planned.modelCalls;
  deps.log?.('deepResearch:planned', { subQuestions: planned.plan.subQuestions.length });

  /* 2. Search, one run per angle ────────────────────────────────────────── */
  const searchResults = (
    await Promise.all(
      planned.plan.subQuestions.map(subQuestion =>
        ctx.invoke<SearchResult>(tasks.search, { subQuestion, limit: budget.resultsPerQuery } satisfies SearchTaskInput),
      ),
    )
  ).filter((result): result is SearchResult => Boolean(result));

  searches += searchResults.reduce((total, result) => total + result.searches, 0);
  warnings.push(...searchResults.flatMap(result => result.warnings));

  const perQuestion = searchResults.map(result => ({ subQuestion: result.subQuestion, hits: result.hits ?? [] }));
  const totalHits = perQuestion.reduce((total, entry) => total + entry.hits.length, 0);

  if (totalHits === 0) {
    throw new ResearchError(
      'NO_SOURCES',
      `No search provider returned a result for "${request.question}". The search keys on the backend may be unset or exhausted.`,
      { retryable: true, details: { subQuestions: planned.plan.subQuestions.length } },
    );
  }

  /* 3. Read, one run per page ───────────────────────────────────────────── */
  const pages = selectPages(perQuestion, budget);
  const reads: ReadResult[] = [];

  for (let offset = 0; offset < pages.length; offset += MAX_FANOUT) {
    const batch = pages.slice(offset, offset + MAX_FANOUT);
    const results = await Promise.all(
      batch.map(page => ctx.invoke<ReadResult>(tasks.read, { url: page.url, subQuestion: page.subQuestion } satisfies ReadTaskInput)),
    );
    reads.push(...results.filter((result): result is ReadResult => Boolean(result)));
  }

  warnings.push(...reads.flatMap(result => result.warnings));

  const readable = reads.filter(result => isReadablePage(result.page));
  const pagesFailed = reads.length - readable.length;

  if (readable.length === 0) {
    throw new ResearchError(
      'NO_SOURCES',
      `Found ${totalHits} search results but could not read any of them. The page reader on the backend is failing.`,
      { retryable: true, details: { attempted: reads.length } },
    );
  }

  /* 4. Extract, bounded by the model budget ─────────────────────────────── */
  const remaining = Math.max(0, budget.maxModelCalls - modelCalls - 1); // one call reserved for synthesis
  const toExtract = readable.slice(0, remaining);
  if (toExtract.length < readable.length) {
    warnings.push(
      `Read ${readable.length} pages but extracted from ${toExtract.length} to stay inside this run's model budget.`,
    );
  }

  const extractions: ExtractResult[] = [];
  for (let offset = 0; offset < toExtract.length; offset += 3) {
    const batch = toExtract.slice(offset, offset + 3);
    const results = await Promise.all(
      batch.map(entry =>
        ctx.invoke<ExtractResult>(tasks.extract, {
          page: entry.page,
          subQuestion: entry.subQuestion,
          maxChars: budget.maxCharsPerPage,
        } satisfies ExtractTaskInput),
      ),
    );
    extractions.push(...results.filter((result): result is ExtractResult => Boolean(result)));
  }

  warnings.push(...extractions.flatMap(result => result.warnings));
  modelCalls += extractions.reduce((total, result) => total + result.modelCalls, 0);

  const rawClaims: Claim[] = extractions.flatMap(result => result.claims);
  const claimsDropped = extractions.reduce((total, result) => total + result.dropped, 0);

  if (rawClaims.length === 0) {
    throw new ResearchError(
      'NO_EVIDENCE',
      `Read ${readable.length} pages but found no claim that could be quoted back to its source.`,
      { details: { pages: readable.length, dropped: claimsDropped } },
    );
  }

  /* 5. Verify ───────────────────────────────────────────────────────────── */
  const verified = await ctx.step<VerifyResult>('verify', () => verifyPhase({ claims: rawClaims }));
  warnings.push(...verified.warnings);
  deps.log?.('deepResearch:verified', {
    claims: verified.claims.length,
    corroborated: verified.claims.filter(claim => claim.status === 'corroborated').length,
  });

  /* 6. Synthesise ───────────────────────────────────────────────────────── */
  const synthesis: SynthesiseResult = await ctx.step<SynthesiseResult>(
    'synthesise',
    () => synthesisePhase({ plan: planned.plan, claims: verified.claims, language: request.language }, deps),
    { retry: { maxRetries: 1, waitDurationMs: 3_000 } },
  );
  warnings.push(...synthesis.warnings);
  modelCalls += synthesis.modelCalls;

  /* 7. Assemble ─────────────────────────────────────────────────────────── */
  const report = await ctx.step<ResearchReport>('assemble', () =>
    assemblePhase(
      {
        request,
        plan: planned.plan,
        claims: verified.claims,
        sections: synthesis.sections,
        pages: reads.map(result => result.page),
        warnings,
        stats: {
          searches,
          pagesRead: readable.length,
          pagesFailed,
          claimsExtracted: verified.claims.length,
          claimsDropped,
          modelCalls,
        },
        startedAt,
      },
      deps,
    ),
  );

  return report;
}

/* ─── Source digest: one URL, one page, one short brief ──────────────────── */

export interface DigestInput {
  url: string;
  focus?: string;
}

export interface DigestResult {
  url: string;
  title: string;
  claims: Claim[];
  markdown: string;
  warnings: string[];
  modelCalls: number;
}

/**
 * Summarise one page the person pointed at.
 *
 * The same evidence rule as deep research, applied to a single page: the brief is
 * built from quotes that were checked against that page. Cheaper than a search
 * because there is nothing to search for.
 */
export async function runSourceDigest(
  ctx: DurableContext,
  tasks: Pick<ResearchTasks, 'read' | 'extract'>,
  deps: ResearchDeps,
  input: DigestInput,
): Promise<DigestResult> {
  const raw = (input ?? {}) as unknown as Record<string, unknown>;
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!/^https?:\/\//i.test(url)) {
    throw new ResearchError('BAD_REQUEST', 'A http(s) URL is required.', { details: { received: url } });
  }

  const focus = typeof raw.focus === 'string' && raw.focus.trim() ? raw.focus.trim().slice(0, 300) : '';
  const subQuestion = focus || 'What are the main factual claims on this page?';

  const read = await ctx.invoke<ReadResult>(tasks.read, { url, subQuestion } satisfies ReadTaskInput);
  if (!read || !isReadablePage(read.page)) {
    throw new ResearchError('NO_SOURCES', `Could not read ${url}${read?.page.error ? `: ${read.page.error}` : ''}.`, {
      retryable: true,
    });
  }

  const extraction = await ctx.invoke<ExtractResult>(tasks.extract, {
    page: read.page,
    subQuestion,
    maxChars: 12_000,
  } satisfies ExtractTaskInput);

  const claims = extraction.claims.map((claim, index) => ({ ...claim, id: `c${index + 1}` }));
  const lines = [
    `# ${read.page.title ?? url}`,
    '',
    focus ? `_Focused on: ${focus}_` : '',
    '',
    ...claims.map(claim => `- ${claim.text} [1]`),
    '',
    claims.length === 0 ? '_No quotable claims were found on this page._' : '',
    '',
    `Source: [${read.page.title ?? url}](${url})${read.page.via ? ` (via ${read.page.via})` : ''}`,
    '',
    `_${extraction.dropped} candidate claim${extraction.dropped === 1 ? '' : 's'} discarded: the quote was not in the page._`,
  ];

  return {
    url,
    title: read.page.title ?? url,
    claims,
    markdown: lines.filter(line => line !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    warnings: [...read.warnings, ...extraction.warnings],
    modelCalls: extraction.modelCalls,
  };
}

/* ─── Compare: the same question across several options ──────────────────── */

export interface CompareInput {
  topic: string;
  options: string[];
  depth?: ResearchRequest['depth'];
  language?: string;
}

export interface CompareResult {
  topic: string;
  options: Array<{ option: string; markdown: string; citations: number; warnings: string[]; failed?: string }>;
  markdown: string;
}

/**
 * Research several options and lay them side by side.
 *
 * Each option is a child workflow with its own step history, so one option
 * failing does not take the comparison with it — the table says which option
 * could not be researched instead of pretending it had nothing to say.
 */
export async function runCompare(
  ctx: DurableContext,
  childFlow: InvokableTask,
  deps: ResearchDeps,
  input: CompareInput,
): Promise<CompareResult> {
  const raw = (input ?? {}) as unknown as Record<string, unknown>;
  const topic = typeof raw.topic === 'string' ? raw.topic.trim() : '';
  const optionsRaw = Array.isArray(raw.options) ? raw.options.filter((entry): entry is string => typeof entry === 'string') : [];

  if (topic.length < 4) throw new ResearchError('BAD_REQUEST', 'A topic is required.');
  if (optionsRaw.length < 2) throw new ResearchError('BAD_REQUEST', 'At least two options are required to compare.');
  if (optionsRaw.length > 5) throw new ResearchError('BAD_REQUEST', 'At most five options can be compared in one run.');

  const depth: ResearchRequest['depth'] = raw.depth === 'quick' || raw.depth === 'deep' ? raw.depth : 'quick';
  const options = optionsRaw.map(option => option.trim().slice(0, 120)).filter(Boolean);

  const results = await Promise.all(
    options.map(async option => {
      try {
        const report = await ctx.invoke<ResearchReport>(childFlow, {
          question: `${option} — ${topic}. What does the evidence say about this option, specifically for ${topic}?`,
          depth,
          ...(typeof raw.language === 'string' ? { language: raw.language } : {}),
        } satisfies ResearchRequest);

        return {
          option,
          markdown: report.sections.map(section => `**${section.heading}** — ${section.body}`).join('\n\n'),
          citations: report.citations.length,
          warnings: report.warnings,
        };
      } catch (error) {
        return {
          option,
          markdown: '',
          citations: 0,
          warnings: [],
          failed: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );

  const lines = [`# ${topic}`, '', `Comparing: ${options.join(' · ')}`, ''];

  for (const result of results) {
    lines.push(`## ${result.option}`, '');
    if (result.failed) {
      lines.push(`_Could not research this option: ${result.failed}_`, '');
      continue;
    }
    if (result.citations === 0) {
      lines.push(`_No citable sources were found for this option._`, '');
      continue;
    }
    lines.push(result.markdown.trim(), '', `_${result.citations} source${result.citations === 1 ? '' : 's'} cited._`, '');
    if (result.warnings.length > 0) {
      lines.push(...result.warnings.map(warning => `- ${warning}`), '');
    }
  }

  lines.push(
    '## How this was produced',
    '',
    `Each option was researched separately with the same evidence rule: a claim is kept only when its quote appears in the page it cites. ${results.filter(result => !result.failed).length} of ${results.length} options produced a report.`,
  );

  return { topic, options: results, markdown: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
}

/** Types re-exported so `definitions.ts` can annotate without importing phases. */
export type { PlanResult, SearchResult, ReadResult, ExtractResult, VerifyResult, SynthesiseResult };
export type { SourceHit };
