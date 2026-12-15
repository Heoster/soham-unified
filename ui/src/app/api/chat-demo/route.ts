/**
 * Chat demo API — development only.
 *
 * `/api/chat-stream` proxies to the Express backend, which is not running in
 * this sandbox, so the chat screen would show "couldn't reach the AI server".
 * When `CHAT_DEMO=true` (set in the local .env.local only), this route answers
 * with a realistic SSE stream so the new widgets — clock, timer, code preview,
 * chart, attachments — can be exercised end to end in the browser.
 *
 * It is disabled by default and is never enabled in a deployment that does not
 * ask for it.
 */

import { NextRequest } from 'next/server';
import { detectWidgetIntent } from '@/lib/chat-widgets';
import { getSohamTime } from '@/lib/soham-time';
import { demoVideoSearch, type DemoVideoResult } from './demo-videos';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const encoder = new TextEncoder();

function sse(event: Record<string, unknown>): Uint8Array {
  return encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** The demo answer for a prompt, plus the status labels it streams through. */
function demoAnswer(message: string): {
  status: string[];
  chunks: string[];
  imageUrl?: string;
  video?: DemoVideoResult;
} {
  const intent = detectWidgetIntent(message);
  const time = getSohamTime();

  // "play <something>" — the video card, emitted before the text finishes.
  const playMatch = message.match(
    /^(?:\/play\s+|(?:please\s+)?(?:play|put on|stream)\s+(?:me\s+)?(?:the\s+)?(?:video\s+|song\s+|music\s+)?)(.+)$/i,
  );
  if (playMatch) {
    const query = playMatch[1].replace(/[.?!]+$/, '').trim();
    const video = demoVideoSearch(query);
    return {
      status: ['Searching YouTube', video.ok ? 'Found the best match' : 'No playable video found'],
      video,
      chunks: video.ok
        ? [
            `Playing **${String(video.video?.title ?? 'the video')}**.\n\n`,
            'If the frame stays black, **Open on YouTube** always works — an embed can be blocked ',
            'by the video owner without the page being told. **Not this one? Next** swaps to the other ',
            'matches found in the same search.',
          ]
        : [
            `I couldn't find a playable video for **${query}**.\n\n`,
            'Retry the search, or use **Search on YouTube** to look for it yourself.',
          ],
    };
  }

  if (intent.clock) {
    return {
      status: ['Reading SOHAM clock', 'Checking the IST time'],
      chunks: [
        `It is **${time.time12} ${time.meridiem} IST** right now — ${time.dateLong}.\n\n`,
        `SOHAM's server clock runs on **India Standard Time (${time.utcOffset})** with no daylight saving, so this is the same time for every visitor. The clock above ticks with the server and shows the day and date under it.`,
      ],
    };
  }

  if (intent.timerSeconds !== null) {
    const minutes = Math.round(intent.timerSeconds / 60);
    return {
      status: ['Setting up the timer'],
      chunks: [
        `Done — here is a **${minutes} minute timer**. Press **Start** and it counts down, `,
        `**Pause** holds it, **Reset** puts it back. It chimes when it reaches zero.\n\n`,
        `Tip: keep the chat open while it runs, or ask me for a "25 minute timer" when you start a study block.`,
      ],
    };
  }

  if (intent.chart) {
    return {
      status: ['Collecting figures', 'Drawing the chart'],
      chunks: [
        'Here are the five largest urban agglomerations in India (2024 estimates):\n\n',
        '| City | Population (millions) |\n|---|---|\n| Mumbai | 21.7 |\n| Delhi | 17.2 |\n| Kolkata | 15.3 |\n| Chennai | 12.1 |\n| Bengaluru | 13.2 |\n\n',
        'Mumbai leads by a clear margin, and Bengaluru has now overtaken Chennai. The chart above is drawn from this table; the figures stay in the message for reference.',
      ],
    };
  }

  if (intent.image) {
    return {
      status: ['Understanding the description', 'Generating the image'],
      chunks: ['Here is a first look at your image — details are in the prompt below it.'],
      imageUrl:
        'https://image.pollinations.ai/prompt/a%20cozy%20reading%20corner%20with%20fairy%20lights%2C%20watercolor%20style?width=768&height=512&nologo=true',
    };
  }

  if (intent.html || intent.codeLanguage) {
    const language = intent.codeLanguage ?? 'html';
    return {
      status: ['Writing the file', 'Compiling the preview', 'Checking it runs'],
      chunks:
        language === 'html'
          ? [
              'Here is a complete single-page clock. The preview is already running it — press **Rerun** after an edit, or **Download** to save `index.html`.\n\n',
              '```html index.html\n',
              '<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="utf-8" />\n  <title>SOHAM Clock</title>\n  <style>\n    body {\n      margin: 0;\n      height: 100vh;\n      display: grid;\n      place-items: center;\n      font-family: ui-sans-serif, system-ui, sans-serif;\n      background: radial-gradient(circle at top, #1e293b, #0b1220);\n      color: #e2e8f0;\n    }\n    .time {\n      font-size: 64px;\n      font-weight: 700;\n      font-variant-numeric: tabular-nums;\n      color: #7dd3fc;\n    }\n    .date {\n      margin-top: 8px;\n      font-size: 13px;\n      letter-spacing: 0.2em;\n      text-transform: uppercase;\n      color: #94a3b8;\n      text-align: center;\n    }\n  </style>\n</head>\n<body>\n  <div>\n    <div class="time" id="time">--:--:--</div>\n    <div class="date" id="date"></div>\n  </div>\n  <script>\n    function render() {\n      const now = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));\n      document.getElementById("time").textContent = now.toLocaleTimeString("en-IN", { hour12: false });\n      document.getElementById("date").textContent = now.toLocaleDateString("en-IN", {\n        weekday: "long", day: "numeric", month: "long", year: "numeric"\n      });\n    }\n    render();\n    setInterval(render, 1000);\n  </script>\n</body>\n</html>\n',
              '```\n\n',
              'The script sets a one-second interval and formats the time in IST, so the page shows the same time as SOHAM.',
            ]
          : [
              `Here is the ${language} version:\n\n`,
              '```' + language + '\n',
              language === 'python'
                ? 'def reverse(text: str) -> str:\n    """Return the text backwards."""\n    return text[::-1]\n\n\nif __name__ == "__main__":\n    print(reverse("SOHAM"))  # MAHOS\n'
                : 'function reverse(text) {\n  return [...text].reverse().join("");\n}\n\nconsole.log(reverse("SOHAM")); // MAHOS\n',
              '```\n\n',
              'Every code block can be copied, saved as a file with the right extension, or opened on its own.',
            ],
    };
  }

  return {
    status: ['Thinking'],
    chunks: [
      `I'm the **offline demo answer** for "${
        message.replace(/\n\nSOHAM_CLOCK[\s\S]*$/, '').slice(0, 80)
      }".\n\n`,
      'Ask me **what the time is**, for a **5 minute timer**, to **create an HTML page**, or to **compare numbers in a chart** — each one brings up a widget you can use. Attach an image with the paperclip to see it in the conversation.',
    ],
  };
}

export async function POST(request: NextRequest) {
  // Development only, and only when asked for. A production build never
  // serves demo answers, whatever the environment says.
  // Two independent gates, so neither a stray env var nor a mis-detected
  // build mode can turn the demo answers on in a real deployment.
  if (process.env.NODE_ENV === 'production' || process.env.CHAT_DEMO !== 'true') {
    return new Response(
      `data: ${JSON.stringify({ type: 'error', text: 'Chat demo is switched off.' })}\n\n`,
      { status: 404, headers: { 'Content-Type': 'text/event-stream' } }
    );
  }

  let body: { message?: string } = {};
  try {
    body = await request.json();
  } catch {
    // fall through to the generic answer
  }

  const message = typeof body.message === 'string' ? body.message : '';
  const answer = demoAnswer(message);

  const stream = new ReadableStream({
    async start(controller) {
      controller.enqueue(
        sse({ type: 'status', text: `SOHAM on IST · ${getSohamTime().time12} ${getSohamTime().meridiem}` })
      );
      await sleep(420);

      for (const status of answer.status) {
        controller.enqueue(sse({ type: 'status', text: status }));
        await sleep(520);
      }

      // The video is announced before the answer finishes, exactly like the
      // backend's real `play` event — the card mounts while text still streams.
      if (answer.video) {
        const {ok, query, video, candidates, message} = answer.video;
        controller.enqueue(sse({type: 'play', ok, query, video, candidates, message}));
        await sleep(260);
      }

      if (answer.imageUrl) {
        controller.enqueue(
          sse({
            type: 'image',
            url: answer.imageUrl,
            provider: 'pollinations',
            text: "Here's your image.",
          })
        );
        controller.enqueue(sse({ type: 'done', modelUsed: 'gemini-3.6-flash (demo)', autoRouted: true }));
        controller.close();
        return;
      }

      for (const chunk of answer.chunks) {
        // Stream in word-sized pieces, like a real token stream.
        const words = chunk.match(/\S+\s*/g) ?? [chunk];
        for (const word of words) {
          if (request.signal.aborted) {
            controller.close();
            return;
          }
          controller.enqueue(sse({ type: 'token', text: word }));
          await sleep(14);
        }
      }

      controller.enqueue(sse({ type: 'done', modelUsed: 'gemini-3.6-flash (demo)', autoRouted: true }));
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
