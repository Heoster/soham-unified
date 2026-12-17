# Chat widgets — how an answer becomes something you can use

Some answers are better used than read: a clock that keeps ticking, a countdown
you can start, code you can run, a chart of the numbers in the reply, the
headlines behind a news summary, the dates of an agenda.

Widgets are decided in **one place** — `src/lib/chat-widgets.ts` — which is
plain TypeScript (no React, no DOM) so the rules can be unit tested and reused
by the chat panel, the message renderer and the export path.

```
user message ──► detectWidgetIntent()      what was asked for (before sending)
                              │
reply + `news` payload ──► inferWidgetsFromReply()   what the turn produced
                              │
                    <MessageWidgets>     how they stack (dumb, memoised)
                              │
              Clock · Timer · News · Events · Image · Chart · Code
```

## The catalogue

| widget | where it comes from | survives a reload as |
|---|---|---|
| `clock` | `detectClockQuestion()` — a question about the time/date in IST | `message.widgetIntent.clock` + `clockSync` |
| `timer` | `detectTimerRequest()` — "5 minute timer", "pomodoro" | `message.widgetIntent.timerSeconds` |
| `image` | `imageUrl` from the backend, or an inline `<svg>` in the reply | `message.imageUrl` / the reply text |
| `chart` | a markdown table in the reply (`chartFromReply`) | the reply text |
| `code` | a fenced block in the reply (`extractCodeFiles`) | the reply text |
| `news` | the backend's structured `news` payload | `message.news` |
| `events` | dates the reply itself states (`eventsFromReply`) | the reply text |

Two rules hold for all of them: **nothing is invented** (a widget renders data
that is already in the turn) and **nothing is asked for twice** (the widget is
derived, never authored by the model).

## News

A news answer is a summary; the useful part is the list. The backend assembles
it in `server/core/news-digest.ts` from the turn's tool results — `news_search`
already ranks dated articles, `web_search` results carry their own links — and
sends it as its own SSE event:

```
{ type: 'news', news: { query, fetchedAt, items: [{ title, url, publisher, publishedAt }] } }
```

The JSON route (`POST /chat`) carries the same object as `news`.

`src/lib/chat-news.ts` re-validates it (`readNews`), because a stored row or an
older wire entry must not reach the DOM as a link: http(s) only, deduped by URL,
capped at six, a missing publisher filled from the host, and a publication time
in the future or before 2000 dropped rather than rendered as "in 3 hours".

`NewsWidget` shows a card per headline: publisher, a real age ("3h ago",
measured from `fetchedAt` so a reopened chat does not lie), and the whole card
is the anchor (`rel="noopener noreferrer"`). An undated story shows **no** time
— "just now" on an unknown date is a claim the reader cannot check.

News is kept separate from `sources` on purpose: citations are links,
headlines carry a publisher and a time, and only some turns have them.

## Events

"What's on this week", an exam timetable, a fixture list: the answer is a
sequence of dated things, and prose makes the reader hunt for each date.
`src/lib/chat-events.ts` reads them out of the reply:

- **only list items, bolded lines and table rows** are considered — a date in a
  sentence is a claim, not an agenda ("the bill was passed on 12 December 2025")
- accepted formats: `2026-03-14`, `14 March 2026`, `March 14, 2026`, `14/03/2026`
  (day first — SOHAM is India-first, where `05/01` is 5 January), `14 Mar`, and
  the forward-looking words `today` / `tonight` / `tomorrow`
- a date with no year rolls forward when that day already passed by more than a
  month ("5 January" said in December means next year)
- impossible dates (`31 February`) are rejected, not rolled into March
- the window is **two days back to two years ahead**: an agenda is forward
  looking, but "today's list" must survive a timezone wobble
- the date text is removed from the row title (the chip already shows it), a
  `—`/`:` split becomes the detail line, and a time on the same line becomes
  `timeLabel`
- deduped by date + title, sorted oldest first, capped at six

`EventsWidget` renders a date chip (day + month) plus the relative label
("Today", "Tomorrow", "in 4 days"), which is emphasised for today/tomorrow.

## Adding a widget

1. add the interface to `ChatWidget` and the union in `src/lib/chat-widgets.ts`,
2. add the builder (`newsWidgetFromDigest` style) and wire it into
   `inferWidgetsFromReply` + `widgetsForStoredMessage`,
3. render it in `src/components/chat/widgets/message-widgets.tsx`,
4. if the data comes from the server, send it as its own SSE event and store it
   on the message (`indexed-db.ts`, `use-chat-history.ts`, `chat-panel.tsx`),
5. persist anything the user asked for through `toStoredIntent` / `fromStoredIntent`,
6. test the rules in `src/lib/*.test.ts` — the widget layer is where a bad row
   becomes a broken-looking product.

## Tests

- `src/lib/chat-news.test.ts` — reader, caps, dedupe, bad dates, ages, widget build
- `src/lib/chat-events.test.ts` — every date format, year rolling, prose ignored,
  past dates dropped, table rows, ordering, caps, labels

`npm run verify` runs them with the rest of the UI suite.
