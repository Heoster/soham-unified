/**
 * The facts behind /build.
 *
 * Kept in one file, separate from the page, for two reasons: the numbers are
 * cited in prose on more than one page, and anything stated here should be
 * checkable against the repository. If a figure moves, update it here and every
 * place that renders it follows.
 *
 * These are repository facts (counts, dependencies, routes), not marketing
 * claims. Where a number could drift, the page reads it from the count that was
 * true when it was last reviewed — see BUILD_LAST_REVIEWED.
 */

export const BUILD_LAST_REVIEWED = '2026-11-18';

/** Counted from `find src/app -name page.tsx` and `find src/app/api -name route.ts`. */
export const ROUTE_COUNTS = {
  pages: 54,
  apiRoutes: 31,
};

/**
 * The stack, grouped by what each layer is FOR rather than alphabetically —
 * a reader wants to know why a thing is there, not that it starts with "r".
 */
export type StackItem = {
  name: string;
  role: string;
  /** The honest reason it is in the project. */
  why: string;
};

export type StackGroup = {
  title: string;
  summary: string;
  items: StackItem[];
};

export const STACK: StackGroup[] = [
  {
    title: 'Framework and rendering',
    summary: 'One Next.js app serves the pages, the API routes and the streaming proxy.',
    items: [
      {
        name: 'Next.js 14 (App Router)',
        role: 'Pages, API routes, middleware',
        why: 'Server routes and React pages in one deployable unit. The chat needs both: a page that streams tokens and a route that proxies the backend without exposing it to the browser.',
      },
      {
        name: 'React 18',
        role: 'UI runtime',
        why: 'Concurrent rendering and Suspense, which is what keeps a token stream from blocking the rest of the page.',
      },
      {
        name: 'TypeScript',
        role: 'Language',
        why: 'The backend contract is a set of loosely-typed JSON events. Types are what catch a misspelled field in an SSE payload before a user does.',
      },
    ],
  },
  {
    title: 'Interface',
    summary: 'A component layer that can be composed into real screens instead of one-off markup.',
    items: [
      {
        name: 'Tailwind CSS',
        role: 'Styling',
        why: 'Utility classes keep the responsive rules next to the markup they apply to. The chat is layout-sensitive at four breakpoints; hunting those in a stylesheet is slower.',
      },
      {
        name: 'shadcn/ui + Radix primitives',
        role: 'Accessible components',
        why: 'Dialogs, popovers and menus that already handle focus trapping, escape keys and screen-reader wiring. Rebuilding those by hand is where accessibility usually breaks.',
      },
      {
        name: 'lucide-react',
        role: 'Icons',
        why: 'Tree-shakeable SVG icons with no icon-font request.',
      },
    ],
  },
  {
    title: 'Content and data',
    summary: 'Markdown in the chat, PDFs out, a local database for history.',
    items: [
      {
        name: 'react-markdown + remark-gfm + remark-math',
        role: 'Rendering replies',
        why: 'Model replies are Markdown with tables, task lists and LaTeX. Each extension adds a syntax the model can safely use.',
      },
      {
        name: 'KaTeX',
        role: 'Math',
        why: 'Rendered maths instead of raw LaTeX. Students reading a solved equation should see an equation.',
      },
      {
        name: 'react-syntax-highlighter (Prism)',
        role: 'Code blocks',
        why: 'Tokenised code with a language label and a copy button, rather than a grey box.',
      },
      {
        name: 'IndexedDB',
        role: 'Chat history',
        why: 'History lives in the browser. It works offline and the server does not need to hold every conversation to show a sidebar.',
      },
      {
        name: 'Firebase Auth',
        role: 'Accounts',
        why: 'Google and email sign-in, plus the identity the backend uses to scope memory.',
      },
      {
        name: 'pdf-lib / PDF pipeline',
        role: 'PDF Analyzer and chat export',
        why: 'Reading documents in, and getting a conversation out as a file someone can keep.',
      },
    ],
  },
  {
    title: 'Motion and data display',
    summary: 'Used sparingly, and switched off when the reader asks for less motion.',
    items: [
      {
        name: 'Recharts',
        role: 'Charts',
        why: 'Charts the model asks for are data, not images: they stay crisp and can be read by a screen reader.',
      },
      {
        name: 'Framer Motion',
        role: 'Transitions',
        why: 'Only where a change of state would otherwise be a jump — overlays and panel transitions.',
      },
      {
        name: 'Three.js / react-three-fiber',
        role: 'Landing visuals',
        why: 'Confined to the marketing pages. The chat itself has no WebGL dependency.',
      },
    ],
  },
  {
    title: 'Infrastructure',
    summary: 'Two hosts, split along a line that turned out to matter.',
    items: [
      {
        name: 'Vercel',
        role: 'Frontend hosting',
        why: 'Next.js deploys natively, previews per branch, and the edge middleware runs the security headers before a request reaches a page.',
      },
      {
        name: 'Render',
        role: 'Backend',
        why: 'The model calls, tool calls and memory live here, behind a secret key. The browser never sees a provider key or a backend URL it could call directly.',
      },
      {
        name: 'Upstash Vector',
        role: 'Memory search',
        why: 'Embeddings for recalling relevant past context without loading an entire history into every prompt.',
      },
      {
        name: '@ducanh2912/next-pwa',
        role: 'Installable app',
        why: 'A service worker and manifest, so SOHAM can be added to a home screen and reopen offline with its shell intact.',
      },
    ],
  },
];

/**
 * The failure log.
 *
 * This is the part most project write-ups skip. Each entry is a real problem
 * this codebase hit, what the symptom looked like, and what actually fixed it.
 * `lesson` is the transferable part — the thing worth reading even by someone
 * building a different app.
 */
export type Failure = {
  title: string;
  symptom: string;
  cause: string;
  fix: string;
  lesson: string;
};

export const FAILURES: Failure[] = [
  {
    title: 'The deploy failed on a timezone variable',
    symptom: 'The Vercel build stopped with "The following environment variables can not be configured: TZ". Nothing was wrong with the code.',
    cause: '`TZ` was set inside `vercel.json`. Vercel reserves that name and rejects the whole configuration rather than ignoring the key.',
    fix: 'Removed the block. The app never needed it: the clock and exported chats set `timeZone: \'Asia/Kolkata\'` explicitly, and the content dates are formatted in UTC, so nothing depends on what the host process happens to be set to.',
    lesson: 'A platform config file is not a place for optimism. Verify every key against the platform\'s own rules, and prefer making the app correct independent of the environment over configuring the environment to suit it.',
  },
  {
    title: 'The very next deploy failed again — on regions',
    symptom: 'After the timezone fix, the build failed a second time: "Deploying Serverless Functions to multiple regions is restricted to the Pro and Enterprise plans."',
    cause: '`regions` listed two entries. The project is on the Hobby plan, which allows exactly one function region.',
    fix: 'Reduced to a single region. The constraint is now documented next to the file so it cannot be quietly re-added.',
    lesson: 'Fixing one platform constraint often reveals the next, because validation runs in order and stops at the first error. Expect to fix several unknown constraints in sequence, not one.',
  },
  {
    title: 'A modal was anchored to the message box',
    symptom: 'The "Analyze Image" dialog dimmed only the bottom strip of the screen and squeezed itself into it, instead of covering the viewport.',
    cause: '`position: fixed` resolves against the nearest ancestor that establishes a containing block, not always the viewport. Two ancestors did: the input bar uses `backdrop-blur`, and the page transition wrapper carried `will-change: transform`.',
    fix: 'Portalled the dialog to `document.body` so it leaves the blurred subtree, and removed the permanent `will-change` from the page transition — which had been silently breaking every other full-screen overlay in the app too.',
    lesson: 'A CSS property that looks decorative can change layout semantics for its descendants. When a fixed element misbehaves, walk its ancestors looking for transform, filter, backdrop-filter, will-change or contain.',
  },
  {
    title: 'The thinking animation promised work that was not happening',
    symptom: 'While waiting for a reply, the UI displayed the pipeline stage — including "Searching the web" — even for questions that needed no search.',
    cause: 'The indicator echoed the backend\'s status events verbatim, so it narrated internal tool use as if it were a promise to the user.',
    fix: 'Replaced the stage text with neutral placeholder lines, and stopped storing the stage names in state at all so they cannot reappear.',
    lesson: 'An interface that reports internal machinery is making a claim it cannot keep. Status text should describe the experience the user is having, not the internal steps you happen to know about.',
  },
  {
    title: 'A reopened chat claimed the video was not found',
    symptom: 'Opening an older conversation showed "Couldn\'t find a video for ──" with empty quotes, directly under a reply that had described the video correctly.',
    cause: 'The failure card was rendered whenever no playable candidate was stored, so absence of data was treated as a failed search. The empty quotes were the tell.',
    fix: 'The card now follows what is actually stored — a hit renders the player, a recorded failure renders the failure — and a failure is only persisted when there is a real query to retry.',
    lesson: 'Punctuation in an error message is evidence. Two empty quote marks pointed at a missing value, and finding the missing value was faster than reading the component.',
  },
  {
    title: 'A class name silently did nothing',
    symptom: 'Tap targets were set to `min-h-11` and looked right in the source. On a phone they stayed 20px tall.',
    cause: '`min-h-11` is not in Tailwind\'s default `min-h` scale, which has only `0`, `full` and `screen`. Tailwind generated no rule at all, and an unknown class fails silently by design.',
    fix: 'Used an arbitrary value, `min-h-[44px]`, then grepped the compiled CSS to confirm `min-height:44px` was actually emitted.',
    lesson: 'Never trust a utility class because it looks plausible. Check the built stylesheet, not the source.',
  },
  {
    title: 'The chat could overflow sideways on desktop',
    symptom: 'A horizontal scrollbar could appear on a long message, only on desktop.',
    cause: 'Message rows capped at `calc(100vw - 5rem)`. `100vw` includes the width of the scrollbar, so the cap was wider than the actual content box.',
    fix: 'Removed the viewport-based cap; percentage caps already did the job correctly.',
    lesson: '`vw` units include the scrollbar. For anything that must fit inside the page, percentages or container queries are the safe measure.',
  },
  {
    title: 'The sidebar squeezed tablets',
    symptom: 'On a 900px tablet the conversation was noticeably cramped while a 280px sidebar stayed permanently open.',
    cause: 'The sidebar\'s collapse breakpoint was 768px, which is a phone breakpoint. A tablet is wide enough to feel like a desktop but not wide enough to afford a docked rail.',
    fix: 'Gave the sidebar its own 1024px threshold, separate from the shared mobile breakpoint used elsewhere in the app.',
    lesson: 'One breakpoint for a whole app is a compromise. A component that consumes a lot of width deserves its own.',
  },
  {
    title: 'Two security headers disagreed, and the stricter one won',
    symptom: 'Clickjacking protection was in the middleware, but the setting that reached the browser was different from the one written there.',
    cause: '`vercel.json` also sent `X-Frame-Options: DENY` on every route while the middleware sent `SAMEORIGIN`. A browser honours the stricter of duplicate values, so the file quietly overrode the code.',
    fix: 'Removed the duplicate. Security headers now have exactly one source, and the middleware is it.',
    lesson: 'Two places setting the same header is not redundancy, it is a conflict with an implicit winner. Grep for a header before assuming your code controls it.',
  },
];

/**
 * The build, in the order it actually happened.
 *
 * `hard` is deliberately present: a step list with no difficulty is a brochure.
 */
export type BuildStep = {
  step: string;
  title: string;
  detail: string;
  hard?: string;
};

export const BUILD_STEPS: BuildStep[] = [
  {
    step: '01',
    title: 'Decide the split: browser, frontend server, backend',
    detail:
      'Three places code can run, and each answer moves security. Model provider keys cannot ship to the browser, so every model call goes through a server. The backend holds those keys and the memory; the frontend proxies to it and never exposes its URL or key to the page.',
  },
  {
    step: '02',
    title: 'Build the chat shell before the chat',
    detail:
      'Header, sidebar, scrolling list, docked composer. Getting the layout right first meant every later feature — citations, video cards, error states — had a place to go that did not need the shell rebuilt.',
    hard: 'A chat screen must fill exactly one viewport: the composer pinned, the list scrolling, nothing else moving. Wrong height rules here produce a page that scrolls as a whole, which feels broken.',
  },
  {
    step: '03',
    title: 'Stream tokens, and keep them smooth',
    detail:
      'Replies arrive as server-sent events. A reader pulls them from the response body, parses each `data:` line, and hands text to a small typewriter so the answer appears at a readable pace rather than in lumps.',
    hard: 'The stream can also carry a video result, an image or a failed tool call, in any order. The parser had to be tolerant: an unknown event is skipped, never fatal.',
  },
  {
    step: '04',
    title: 'Make the contract explicit',
    detail:
      'Every event has a documented shape: `status`, `token`, `image`, `play`, `sources`, `tools`, `done`, `error`. The frontend treats the backend as untrusted input and re-validates anything that becomes a link or renders markup.',
    hard: 'Backward compatibility. An older backend emits none of the newer events, and the UI must degrade to something sensible instead of rendering empty shells.',
  },
  {
    step: '05',
    title: 'Add the surfaces a real conversation needs',
    detail:
      'Citations under answers, a source list that survives reloads, per-message tools and latency, a dim warning when live data fails, and an error bubble that keeps its place with a working Retry — not a toast that vanishes before it can be read.',
  },
  {
    step: '06',
    title: 'Persist history in the browser',
    detail:
      'Chats are stored in IndexedDB, which keeps the server from needing a copy of every conversation and keeps history working offline. Stored records are re-validated on the way back out, because data on disk is a different trust boundary from data on the wire.',
  },
  {
    step: '07',
    title: 'Harden, then verify the hardening',
    detail:
      'Debug endpoints return 403 in production, the demo route 404s, the health route redacts backend details and reports degraded honestly, and security headers are set once, in one place.',
    hard: 'The verification is the work. It is easy to believe a gate exists because a route returns early somewhere; proving it required running a production build and curling each route for its real status code.',
  },
  {
    step: '08',
    title: 'Make it deployable, which is not the same as making it build',
    detail:
      'A clean production build on the developer machine says nothing about platform validation. Two deploy failures later, the lesson was written down next to the config file.',
  },
  {
    step: '09',
    title: 'Polish for phone, tablet and desktop',
    detail:
      'Touch targets at 44px, safe-area padding for notched screens, a sidebar that becomes a drawer before it crowds the conversation, and a composer aligned to the same measure as the messages it sits under.',
  },
];
