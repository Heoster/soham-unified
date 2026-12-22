/**
 * Doubles for the three things the pipeline touches.
 *
 * The fake model is deliberately *not* a stub that returns whatever the test
 * wants: it reads the prompt it was given and answers in the shape the real model
 * is asked for. That matters for extraction, where it quotes the excerpts from the
 * prompt — which means the quote verifier is exercised against text that really
 * is in the page, and a broken verifier would fail the test instead of passing it.
 */

import type { DurableContext, InvokableTask } from '../research/flow';
import type { PageRead, ResearchDeps, SourceHit } from '../research/types';
import { createDeps } from '../backend';

export interface FakeWorld {
  pages: Record<string, PageRead>;
  searchResults: Record<string, SourceHit[]>;
  /** Quote text that is NOT in the page, to prove the verifier rejects it. */
  fabricateEveryOtherClaim?: boolean;
  /** Make the search for these queries throw. */
  failingQueries?: string[];
  /** Fail the model on the plan call, to exercise the fallback. */
  failPlan?: boolean;
  /** Return this instead of JSON for the plan call. */
  planReply?: string;
  modelCalls: Array<{ kind: 'plan' | 'extract' | 'synthesise' | 'unknown'; prompt: string }>;
}

export function createWorld(overrides: Partial<FakeWorld> = {}): FakeWorld {
  return {
    pages: {},
    searchResults: {},
    modelCalls: [],
    ...overrides,
  };
}

function classifyPrompt(prompt: string): 'plan' | 'extract' | 'synthesise' | 'unknown' {
  if (prompt.includes('Turn a question into a small research plan')) return 'plan';
  if (prompt.includes('Extract the claims this page makes')) return 'extract';
  if (prompt.includes('Write the body of a research report')) return 'synthesise';
  return 'unknown';
}

/** Pull the `[n] excerpt` lines out of an extraction prompt. */
function excerptsFrom(prompt: string): string[] {
  const block = prompt.split('EXCERPTS (the only text you may quote):')[1] ?? '';
  return block
    .split('\n')
    .map(line => line.match(/^\[(\d+)\]\s(.*)$/))
    .filter((match): match is RegExpMatchArray => Boolean(match))
    .map(match => match[2].trim());
}

export function createFakeDeps(world: FakeWorld, clock = { now: new Date('2026-12-15T09:00:00.000Z') }): ResearchDeps {
  let tick = 0;

  return {
    now: () => {
      // Advance a second per call so elapsed time is non-zero and deterministic.
      const date = new Date(clock.now.getTime() + tick * 1_000);
      tick++;
      return date;
    },

    async model(prompt) {
      const kind = classifyPrompt(prompt);
      world.modelCalls.push({ kind, prompt });

      if (kind === 'plan') {
        if (world.failPlan) throw new Error('model exploded');
        return { text: world.planReply ?? JSON.stringify({
          intent: 'Establish what is known and where sources disagree.',
          needsFreshData: false,
          caveats: ['Nothing public measures the last 24 hours.'],
          subQuestions: [
            { question: 'What is the current state of the thing?', why: 'Baseline.', queries: ['thing state 2026'] },
            { question: 'What do critics say about the thing?', why: 'Balance.', queries: ['thing criticism'] },
          ],
        }) };
      }

      if (kind === 'extract') {
        const excerpts = excerptsFrom(prompt);
        const claims = excerpts.slice(0, 2).map((excerpt, index) => {
          if (world.fabricateEveryOtherClaim && index === 1) {
            return { text: 'A claim whose quote is nowhere on the page, invented upstream.', quote: 'This sentence does not appear in the source at all, anywhere.' };
          }
          return { text: sentenceCase(excerpt), quote: excerpt };
        });
        return { text: JSON.stringify({ claims }) };
      }

      if (kind === 'synthesise') {
        // Cite the claims the prompt offered, the way the real prompt asks.
        const ids = [...prompt.matchAll(/^(c\d+) \|/gm)].map(match => match[1]);
        const first = ids[0] ?? 'c1';
        const second = ids[1] ?? first;
        return { text: JSON.stringify({
          sections: [
            { heading: 'What is established', body: `The sources agree on the basics {{${first}}}. See also https://invented.example/fake for more.` },
            { heading: 'What is contested', body: `Critics disagree with the mainstream account {{${second}}} and with a claim that does not exist {{c999}}.` },
          ],
        }) };
      }

      return { text: '[]' };
    },

    async search(query) {
      if (world.failingQueries?.includes(query)) throw new Error('provider 503');
      return world.searchResults[query] ?? [];
    },

    async readPage(url) {
      const page = world.pages[url];
      if (!page) return { url, text: '', error: 'not found in the fake world' };
      return page;
    },
  };
}

function sentenceCase(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

/**
 * A page whose body contains quotable sentences about a topic.
 *
 * One sentence per line, which is how the reader returns most articles and what
 * `candidateQuotes` treats as a quotable block.
 */
export function fakePage(url: string, title: string, sentences: string[]): PageRead {
  return { url, title, text: sentences.join('\n'), via: 'fake-reader' };
}

/** A context that runs everything inline, which is exactly a replay-free flow. */
export function createFakeContext(options: { failStep?: string } = {}): DurableContext & { steps: string[]; invokes: string[] } {
  const steps: string[] = [];
  const invokes: string[] = [];

  return {
    steps,
    invokes,
    async step<T>(name: string, fn: () => T | Promise<T>, _options?: { retry?: unknown }): Promise<T> {
      if (options.failStep === name) throw new Error(`step ${name} failed on purpose`);
      steps.push(name);
      return await fn();
    },
    async invoke<T>(target: InvokableTask, ...args: unknown[]): Promise<T> {
      invokes.push(target.name);
      return (await target.func({}, ...args)) as T;
    },
  };
}

/**
 * The backend client, driven against a fake `fetch`.
 *
 * Included here rather than in the test file so the real `createDeps` code path —
 * URL building, headers, error mapping — is what gets exercised.
 */
export function depsWithStubbedFetch(
  handler: (url: string, init: RequestInit) => { status: number; body: string },
  options: { apiKey?: string; serviceToken?: string } = {},
): ResearchDeps {
  const stub = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const result = handler(url, init ?? {});
    return new Response(result.body, { status: result.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  return createDeps(
    {
      baseUrl: 'https://backend.test',
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
      ...(options.serviceToken ? { serviceToken: options.serviceToken } : {}),
      timeouts: { modelMs: 5_000, searchMs: 5_000, readMs: 5_000 },
    },
    { fetchImpl: stub, log: () => {} },
  );
}

/** The requests the stub was given, for asserting headers and bodies. */
export function recordingFetch(): {
  fetchImpl: typeof fetch;
  requests: Array<{ url: string; headers: Record<string, string>; body: unknown }>;
} {
  const requests: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    requests.push({ url, headers, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ success: true, text: 'ok', sources: [], url, text2: '' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  return { fetchImpl, requests };
}
