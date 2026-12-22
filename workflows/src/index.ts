/**
 * Entry point.
 *
 * There is no HTTP server here and there should not be one: under Render the SDK
 * opens its own socket and this process exists to execute the flows and tasks that
 * `definitions` registered. Locally, `npm start` has nothing to serve — use
 * `npm run research -- "your question"` (see `local.ts`) or
 * `render workflows dev -- npm start` for the real local runner.
 */

import { REGISTERED } from './definitions';

const socketPath = process.env.RENDER_SDK_SOCKET_PATH;

if (socketPath) {
  process.stdout.write(
    `[research] ${REGISTERED.service} ready on ${socketPath}\n` +
      `[research] flows: ${REGISTERED.flows.join(', ')}\n` +
      `[research] tasks: ${REGISTERED.tasks.join(', ')}\n`,
  );
} else {
  process.stdout.write(
    '[research] definitions loaded, but no RENDER_SDK_SOCKET_PATH is set, so there is nothing to serve.\n' +
      '[research] Under Render the SDK starts its own server. Locally, either:\n' +
      '  npm run research -- "your question" --depth quick   (runs the pipeline in this process)\n' +
      '  render workflows dev -- npm start                    (starts the real local runner on :8120)\n',
  );
}

// Nothing else to do: the SDK's task server holds the event loop when it starts.
