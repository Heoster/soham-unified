/**
 * Run the pipeline in this process, against the real backend.
 *
 * This is the fastest way to find out whether a prompt change helped, and the only
 * way to try the service before deploying it. It is *not* a substitute for the
 * durable runner: there are no retries and no replay here, so a transient 502 ends
 * the run. That is on purpose — during development, a failure that stops is more
 * useful than a failure that silently retries four times and then succeeds for a
 * reason nobody understands.
 *
 *   npm run research -- "How does Render Workflows pricing work?" --depth quick
 *   npm run research -- --url https://example.com/article
 *   npm run research -- "topic" --json
 *
 * Requires SOHAM_BACKEND_URL (defaults to the production backend) and, for a
 * metered backend, SOHAM_API_KEY in the environment.
 */

import { backendConfigFromEnv, createDeps } from './backend';
import { describeError } from './errors';
import { runDeepResearch, runSourceDigest, type DurableContext, type InvokableTask } from './research/flow';
import { readSourceTask, extractClaimsTask, searchSourcesTask } from './definitions';

interface Args {
  question?: string;
  url?: string;
  depth?: 'quick' | 'standard' | 'deep';
  language?: string;
  json: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { json: false };
  const rest: string[] = [];

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--json') args.json = true;
    else if (arg === '--url') args.url = argv[++index];
    else if (arg === '--depth') {
      const value = argv[++index];
      args.depth = value === 'quick' || value === 'deep' ? value : 'standard';
    } else if (arg === '--language') args.language = argv[++index];
    else if (arg.startsWith('--depth=')) {
      const value = arg.slice('--depth='.length);
      args.depth = value === 'quick' || value === 'deep' ? value : 'standard';
    } else if (!arg.startsWith('--')) rest.push(arg);
  }

  if (rest.length > 0) args.question = rest.join(' ');
  return args;
}

/**
 * A context that does exactly what a durable one would, minus durability.
 *
 * `step` calls the function; `invoke` calls the task's own body. Same code, same
 * order, no Render — which is also how the tests drive the flow.
 */
const inProcessContext: DurableContext = {
  async step<T>(_name: string, fn: () => T | Promise<T>, _options?: { retry?: unknown }): Promise<T> {
    return await fn();
  },
  async invoke<T>(target: InvokableTask, ...args: unknown[]): Promise<T> {
    return (await target.func({}, ...args)) as T;
  },
};

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const deps = createDeps(backendConfigFromEnv());

  if (args.url) {
    const digest = await runSourceDigest(inProcessContext, { read: readSourceTask, extract: extractClaimsTask }, deps, {
      url: args.url,
      ...(args.question ? { focus: args.question } : {}),
    });
    process.stdout.write(args.json ? `${JSON.stringify(digest, null, 2)}\n` : `${digest.markdown}\n`);
    return;
  }

  if (!args.question) {
    process.stderr.write(
      'Usage:\n' +
        '  npm run research -- "your question" [--depth quick|standard|deep] [--language en] [--json]\n' +
        '  npm run research -- --url https://example.com/page [focus text]\n',
    );
    process.exitCode = 2;
    return;
  }

  const report = await runDeepResearch(
    inProcessContext,
    { search: searchSourcesTask, read: readSourceTask, extract: extractClaimsTask },
    deps,
    {
      question: args.question,
      depth: args.depth ?? 'standard',
      ...(args.language ? { language: args.language } : {}),
    },
  );

  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }

  process.stdout.write(`${report.markdown}\n`);
  process.stderr.write(
    `\n[local] ${report.stats.searches} searches · ${report.stats.pagesRead} pages · ` +
      `${report.stats.claimsExtracted} claims (${report.stats.claimsCorroborated} corroborated, ` +
      `${report.stats.claimsConflicted} disputed) · ${report.stats.modelCalls} model calls · ` +
      `${(report.stats.elapsedMs / 1000).toFixed(1)}s\n`,
  );
}

main().catch(error => {
  process.stderr.write(`[local] run failed: ${describeError(error)}\n`);
  process.exitCode = 1;
});
