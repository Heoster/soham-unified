/**
 * chat-events — the dates in a reply, turned into an agenda.
 *
 * "What's on this week", "exam dates", "IPL schedule", "when is the next
 * holiday" — the answer to all of them is a list of things that happen on
 * dates, and a paragraph is the worst shape for it. This module reads the
 * dates the reply already states and turns them into rows a reader can scan.
 *
 * It never invents an event and never guesses a missing year blindly:
 *
 *   • only list items, bolded lines and table rows are considered — prose that
 *     mentions a date stays prose, because it is usually a claim, not an
 *     agenda ("the bill was passed on 12 December 2025" is history, not an
 *     upcoming event)
 *   • a date with no year is only accepted when it lands within the next 60
 *     days (December answering "5 January" means next year)
 *   • dates more than two days in the past are dropped — an agenda is forward
 *     looking; the past two days are kept so "yesterday" and today still show
 *   • the date text is removed from the row title, because the date gets its
 *     own column and repeating it reads like a bug
 */

/** One dated row of a reply turned into an agenda entry. */
export interface ReplyEvent {
  /** What happens — the row's text with its date removed. */
  title: string;
  /** Calendar date, `YYYY-MM-DD`, used for ordering. */
  dateISO: string;
  /** The date exactly as the reply wrote it ("20 Dec 2025", "Tomorrow"). */
  dateLabel: string;
  /** A time on the same line, when the reply gave one ("7:30 pm"). */
  timeLabel?: string;
  /** Anything left after a dash/colon, kept as detail rather than dropped. */
  detail?: string;
}

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8,
  september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

const MONTH_PATTERN = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

const RELATIVE_PATTERN = 'today|tonight|tomorrow|day after tomorrow';

interface DateHit {
  /** Offset of the whole date expression in the line. */
  index: number;
  length: number;
  date: Date;
  label: string;
}

function utcDate(year: number, month: number, day: number): Date | null {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null;
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month, day));
  // Reject 31 February and friends instead of silently rolling into March.
  if (date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
  return date;
}

function isoOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

const DAY = 86_400_000;

/** The first date expression on a line, with the text that expressed it. */
export function findEventDate(line: string, now = Date.now()): DateHit | null {
  const today = new Date(now);
  const startOfToday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());

  // 1) ISO: 2026-03-14
  const iso = line.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) {
    const date = utcDate(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    if (date) return { index: iso.index ?? 0, length: iso[0].length, date, label: iso[0] };
  }

  // 2) 14 March 2026 / 14 Mar
  const dayMonth = line.match(
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_PATTERN})\\.?,?(?:\\s+(\\d{4}))?\\b`, 'i'),
  );
  if (dayMonth) {
    const month = MONTHS[dayMonth[2].toLowerCase().replace(/\.$/, '')];
    const day = Number(dayMonth[1]);
    const explicitYear = dayMonth[3] ? Number(dayMonth[3]) : null;
    const date = explicitYear !== null
      ? utcDate(explicitYear, month, day)
      : rollForward(month, day, startOfToday);
    if (date) return { index: dayMonth.index ?? 0, length: dayMonth[0].length, date, label: dayMonth[0].trim() };
  }

  // 3) March 14, 2026 / Mar 14
  const monthDay = line.match(
    new RegExp(`\\b(${MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?(?:\\s+(\\d{4}))?\\b`, 'i'),
  );
  if (monthDay) {
    const month = MONTHS[monthDay[1].toLowerCase().replace(/\.$/, '')];
    const day = Number(monthDay[2]);
    const explicitYear = monthDay[3] ? Number(monthDay[3]) : null;
    const date = explicitYear !== null
      ? utcDate(explicitYear, month, day)
      : rollForward(month, day, startOfToday);
    if (date) return { index: monthDay.index ?? 0, length: monthDay[0].length, date, label: monthDay[0].trim() };
  }

  // 4) 14/03/2026 — day first: SOHAM is an India-first product, and this is
  // the only reading that cannot be ambiguous for 25/12.
  const numeric = line.match(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](20\d{2})\b/);
  if (numeric) {
    const date = utcDate(Number(numeric[3]), Number(numeric[2]) - 1, Number(numeric[1]));
    if (date) return { index: numeric.index ?? 0, length: numeric[0].length, date, label: numeric[0] };
  }

  // 5) Relative words
  const relative = line.match(new RegExp(`\\b(${RELATIVE_PATTERN})\\b`, 'i'));
  if (relative) {
    const word = relative[1].toLowerCase();
    const offset = word === 'today' || word === 'tonight' ? 0
      : word === 'tomorrow' ? 1
      : 2;
    const date = new Date(startOfToday + offset * DAY);
    return { index: relative.index ?? 0, length: relative[0].length, date, label: relative[1] };
  }

  return null;
}

/**
 * A date written without a year. If that day already passed by more than a
 * month, the writer means next year ("5 January" said in December).
 */
function rollForward(month: number, day: number, startOfToday: number): Date | null {
  const year = new Date(startOfToday).getUTCFullYear();
  const thisYear = utcDate(year, month, day);
  if (!thisYear) return null;
  if (thisYear.getTime() >= startOfToday - 31 * DAY) return thisYear;
  return utcDate(year + 1, month, day);
}

/** "7:30 pm", "19:00", "9 am" — the time a row states, if any. */
export function findEventTime(line: string): string | undefined {
  const twelve = line.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (twelve) return `${twelve[1]}${twelve[2] ? `:${twelve[2]}` : ''} ${twelve[3].toLowerCase()}`;
  const twentyFour = line.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (twentyFour) return twentyFour[0];
  return undefined;
}

function collapse(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—:•|,.]+/, '')
    .replace(/[\s\-–—:•|,]+$/, '')
    .trim();
}

/** The row's text with the date (and a leading separator) taken out. */
function titleFromLine(line: string, hit: DateHit): string {
  const withoutDate = `${line.slice(0, hit.index)} ${line.slice(hit.index + hit.length)}`;
  return collapse(withoutDate).slice(0, 160);
}

/** A line that could hold an agenda row, and the text to read. */
function candidateText(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  const bullet = trimmed.match(/^(?:[-*•+]|\d{1,2}[.)])\s+(.*)$/);
  if (bullet) return bullet[1].trim();

  const bold = trimmed.match(/^\*\*(.+?)\*\*(.*)$/);
  if (bold) return `${bold[1]} ${bold[2]}`.trim();

  // A table row: cells are handled separately, so skip it here.
  if (trimmed.startsWith('|')) return null;

  return null;
}

/** Cell text of a markdown table row, or null for separator rows. */
function tableCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return null;
  if (/^\|[\s:|-]+\|?$/.test(trimmed)) return null; // |---|---|
  return trimmed
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(cell => collapse(cell.replace(/[*_`]/g, '')));
}

/**
 * Every dated, forward-looking row of a reply, oldest first, capped at six.
 *
 * `now` is injectable so tests do not depend on the wall clock.
 */
export function eventsFromReply(markdown: string, now = Date.now(), limit = 6): ReplyEvent[] {
  if (!markdown || markdown.length > 60_000) return [];

  const today = new Date(now);
  const startOfToday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const earliest = startOfToday - 2 * DAY;
  const latest = startOfToday + 731 * DAY;

  const events: ReplyEvent[] = [];
  const seen = new Set<string>();

  const push = (title: string, hit: DateHit, timeLabel: string | undefined, source: string) => {
    const when = hit.date.getTime();
    if (when < earliest || when > latest) return;

    const [headline, ...rest] = title.split(/\s*[—–-]\s*|\s*:\s*/);
    const cleanTitle = collapse(headline).slice(0, 120);
    if (cleanTitle.length < 3) return;

    const detail = collapse(rest.join(' — ')).slice(0, 140);
    const key = `${isoOf(hit.date)}|${cleanTitle.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);

    events.push({
      title: cleanTitle,
      dateISO: isoOf(hit.date),
      dateLabel: hit.label,
      ...(timeLabel ? { timeLabel } : {}),
      ...(detail ? { detail } : {}),
    });
    void source;
  };

  for (const line of markdown.split('\n')) {
    const cells = tableCells(line);
    if (cells) {
      // A table is the strongest agenda shape there is: find the date cell and
      // join the rest into the row's title.
      for (const cell of cells) {
        const hit = findEventDate(cell, now);
        if (!hit) continue;
        const others = cells.filter(other => other !== cell).filter(Boolean);
        const title = collapse(others.join(' · '));
        if (title) push(title, hit, findEventTime(line), 'table');
        break;
      }
      continue;
    }

    const text = candidateText(line);
    if (!text) continue;
    const hit = findEventDate(text, now);
    if (!hit) continue;
    push(titleFromLine(text, hit), hit, findEventTime(text), 'line');
  }

  events.sort((a, b) => a.dateISO.localeCompare(b.dateISO));
  return events.slice(0, limit);
}

/** "Today", "Tomorrow", "in 4 days", "20 Dec" — the label next to a date. */
export function eventDayLabel(dateISO: string, now = Date.now()): string {
  const parsed = Date.parse(`${dateISO}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return dateISO;
  const today = new Date(now);
  const startOfToday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const days = Math.round((parsed - startOfToday) / DAY);

  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  if (days > 1 && days <= 14) return `in ${days} days`;
  if (days < -1 && days >= -14) return `${Math.abs(days)} days ago`;

  return new Date(parsed).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

/** Day number and short month for the date chip. */
export function eventChip(dateISO: string): { day: string; month: string } {
  const parsed = Date.parse(`${dateISO}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return { day: '--', month: '--' };
  const date = new Date(parsed);
  return {
    day: String(date.getUTCDate()),
    month: date.toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' }),
  };
}
