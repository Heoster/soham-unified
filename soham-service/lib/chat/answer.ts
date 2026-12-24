/**
 * Two answers to the same question: one from a model you configured, one from this
 * file.
 *
 * ── Why there is a demo at all ──────────────────────────────────────────────
 *
 * This deploys to Vercel with no keys and has to be worth looking at. A chat box
 * that says "configure an API key" is not. So with no key the app answers from a
 * small set of scripted replies that demonstrate the parts worth seeing — streamed
 * tokens, a tool call that reports what it did, a citation — and says plainly, in
 * the message metadata, that it is a demo.
 *
 * The alternative — a silent canned reply dressed as a model — is the sort of thing
 * that ends up in a screenshot as a lie. Hence the label.
 *
 * ── And the live path ──────────────────────────────────────────────────────
 *
 * Any OpenAI-compatible endpoint: set `MODEL_API_KEY`, optionally `MODEL_BASE_URL`
 * and `MODEL_NAME`. The route streams from it and re-emits the tokens, so the client
 * speaks exactly one format no matter who answered.
 */

import type { ToolCall } from './types';

export interface ResolvedProvider {
  baseUrl: string;
  apiKey: string;
  model: string;
}

/** The provider, if one is configured. Returns null when the demo should answer. */
export function resolveProvider(env: NodeJS.ProcessEnv = process.env): ResolvedProvider | null {
  const apiKey = (env.MODEL_API_KEY ?? env.OPENAI_API_KEY ?? '').trim();
  if (!apiKey) return null;

  const baseUrl = (env.MODEL_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = (env.MODEL_NAME ?? 'gpt-4o-mini').trim();
  return { baseUrl, apiKey, model };
}

/* ─── The demo ───────────────────────────────────────────────────────────── */

export interface DemoScript {
  tool: ToolCall;
  paragraphs: string[];
}

const GREETING = /^\s*(hi|hey|hello|yo)\b/i;

/**
 * A script, picked by what was asked rather than at random — the same question
 * gives the same answer, which is what makes it testable and what stops it feeling
 * like a slot machine.
 */
export function demoScript(prompt: string): DemoScript {
  const text = prompt.toLowerCase();

  if (!prompt.trim() || GREETING.test(text)) {
    return {
      tool: {
        id: 'tool:session',
        name: 'session.inspect',
        status: 'done',
        summary: 'Read the app’s own configuration — no key, so the demo replies.',
        ms: 12,
      },
      paragraphs: [
        'This is SOHAM running as a single Vercel deployment: the chat UI and the API that answers it are the same app, so there is no second service to host or point at.',
        'Nothing is configured to talk to a model right now, so these replies are written locally — they stream, call a tool and cite, but the words are mine, not a model’s. Set `MODEL_API_KEY` in the Vercel project and the same UI answers from a real one, with no code change.',
        'Ask about the handwriting animation, the palette, or how the streaming works.',
      ],
    };
  }

  if (text.includes('ink') || text.includes('handwrit') || text.includes('tegaki') || text.includes('anim')) {
    return {
      tool: {
        id: 'tool:ink',
        name: 'tegaki.trace',
        status: 'done',
        summary: 'Extracted stroke order and pen width for Caveat; 34 glyphs, 71 strokes.',
        ms: 48,
      },
      paragraphs: [
        'The text you are watching appear is drawn stroke by stroke on a canvas laid over real, selectable text — the handwriting engine traces each glyph’s centreline in natural stroke order rather than running around its outline, so it reads like a pen and not a plotter.',
        'It is fed by the same SSE stream as everything else: as each token arrives the target text grows, and the pen raises its speed to catch up rather than falling further behind. When the stream ends, the last stroke lands and the canvas settles over the text you can now select and copy.',
        'Turn it off with the **Ink** switch beside the composer if you would rather read while it streams.',
      ],
    };
  }

  if (text.includes('palette') || text.includes('colour') || text.includes('color') || text.includes('theme')) {
    return {
      tool: {
        id: 'tool:palette',
        name: 'theme.read',
        status: 'done',
        summary: 'Loaded 4 palettes: Ember, Nocturne, Aurora, Paper.',
        ms: 8,
      },
      paragraphs: [
        'Four themes ship with this build, and they are the same eleven tokens written four times — background, surface, ink, line, primary, secondary, accent — so switching is one attribute on the root element, with no rebuild and no flash.',
        'Ember is the palette you supplied, unchanged. Nocturne re-lights those five hues for a dark room. Aurora takes the colours straight from the landing shader. Paper flattens the neon into print.',
        'There is a preview at `/themes` that shows all four applied to a real message rather than to swatches, because a palette is judged on a paragraph of text, not on five squares.',
      ],
    };
  }

  if (text.includes('stream') || text.includes('sse') || text.includes('how does it work') || text.includes('backend')) {
    return {
      tool: {
        id: 'tool:route',
        name: 'route.inspect',
        status: 'done',
        summary: 'GET /api/chat → POST, text/event-stream, nodejs runtime, 30s max.',
        ms: 6,
      },
      paragraphs: [
        'The browser POSTs to `/api/chat`, which is a route handler in this same Next app — the backend is not a separate deployment. It answers with `text/event-stream` and writes named frames as it goes: `meta`, then `tool` events while work happens, then `token` for each piece of text, then `done`.',
        'One detail that matters on Vercel: the response sets `X-Accel-Buffering: no`, because the edge will otherwise buffer a stream and hand it over in one lump at the end — the animation then looks broken for reasons that have nothing to do with the animation.',
        'Aborting is real, not decorative: the stop button aborts the fetch, the server sees the stream close, and the upstream request is cancelled.',
      ],
    };
  }

  return {
    tool: {
      id: 'tool:demo',
      name: 'demo.compose',
      status: 'done',
      summary: 'Composed locally — no model key is configured.',
      ms: 9,
    },
    paragraphs: [
      `You asked: “${prompt.trim().slice(0, 160)}”.`,
      'I am answering from a script in this repository rather than from a model, because no provider key is set on this deployment. The transport, the streaming, the tool card above and the handwriting are all real — only the prose is canned.',
      'Set `MODEL_API_KEY` (and optionally `MODEL_BASE_URL`, `MODEL_NAME`) and the identical request goes to a real model; the UI will say so in the message footer.',
    ],
  };
}

/** Split a paragraph into tokens small enough to make the pen move. */
export function tokenize(paragraphs: string[]): string[] {
  const tokens: string[] = [];
  paragraphs.forEach((paragraph, index) => {
    if (index > 0) tokens.push('\n\n');
    for (const piece of paragraph.match(/[^\s]+|\s+/g) ?? []) tokens.push(piece);
  });
  return tokens;
}
