/**
 * SOHAM time — the one clock the whole product shows.
 *
 * SOHAM's server clock runs on India Standard Time (IST, UTC+05:30): see
 * `next.config.js` (TZ default) and `apphosting.yaml` (TZ env). Everything
 * user-facing is rendered with Intl and an explicit `timeZone`, so a visitor
 * abroad still sees the same IST time the server reports, never their own
 * device clock.
 *
 * Client and server both import this file, so keep it free of Node APIs.
 */

export const SOHAM_TIME_ZONE = 'Asia/Kolkata';
export const SOHAM_TIME_ZONE_LABEL = 'IST';
export const SOHAM_TIME_ZONE_NAME = 'India Standard Time';
/** IST never observes daylight saving, so the offset is a constant. */
export const SOHAM_UTC_OFFSET_MINUTES = 5 * 60 + 30;

export interface SohamTime {
  /** ISO-8601 instant in UTC, e.g. 2026-11-18T09:14:05.000Z */
  iso: string;
  /** Wall-clock time in IST, e.g. 2026-11-18T14:44:05.000+05:30 */
  isoLocal: string;
  /** 24-hour clock, e.g. "14:44" */
  time: string;
  /** 24-hour clock with seconds, e.g. "14:44:05" */
  timeWithSeconds: string;
  /** e.g. "02:44 PM" — the form used by the digital clock widget */
  time12: string;
  /** "AM" or "PM" */
  meridiem: 'AM' | 'PM';
  hour: number;
  minute: number;
  second: number;
  /** "Wednesday, 18 November 2026" */
  dateLong: string;
  /** "18 Nov 2026" */
  dateShort: string;
  /** "Wednesday" */
  weekday: string;
  /** Day of the month, 1-31 */
  day: number;
  /** 0 = January */
  month: number;
  year: number;
  timezone: typeof SOHAM_TIME_ZONE;
  timezoneLabel: typeof SOHAM_TIME_ZONE_LABEL;
  utcOffsetMinutes: number;
  /** "UTC+05:30" */
  utcOffset: string;
}

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = partsFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {timeZone: SOHAM_TIME_ZONE, ...options});
    partsFormatters.set(key, formatter);
  }
  return formatter;
}

function readParts(date: Date, options: Intl.DateTimeFormatOptions, locale = 'en-GB'): Record<string, string> {
  const parts = partsFormatter(locale, options).formatToParts(date);
  const result: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') result[part.type] = part.value;
  }
  return result;
}

function toNumber(value: string | undefined, fallback = 0): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * All the pieces of an IST timestamp SOHAM needs: the digital clock, the
 * header chip, the date under a reply and the context handed to the model.
 */
export function getSohamTime(date: Date = new Date()): SohamTime {
  const clock = readParts(date, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const calendar = readParts(date, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const short = readParts(date, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  const hour24 = toNumber(clock.hour) % 24;
  const minute = toNumber(clock.minute);
  const second = toNumber(clock.second);
  const meridiem: 'AM' | 'PM' = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const pad = (value: number) => String(value).padStart(2, '0');

  const day = toNumber(calendar.day, 1);
  const monthName = calendar.month ?? 'January';
  const year = toNumber(calendar.year, date.getUTCFullYear());
  const monthIndex = MONTH_NAMES.findIndex(name => name.toLowerCase() === monthName.toLowerCase());

  // Wall-clock time in IST expressed as an offset ISO string. `date` is an
  // instant, so shifting it by the IST offset and printing the UTC fields is
  // exactly the IST wall clock.
  const shifted = new Date(date.getTime() + SOHAM_UTC_OFFSET_MINUTES * 60_000);
  const isoLocal = `${shifted.toISOString().slice(0, 19)}.${String(shifted.getUTCMilliseconds()).padStart(3, '0')}+05:30`;

  return {
    iso: date.toISOString(),
    isoLocal,
    time: `${pad(hour24)}:${pad(minute)}`,
    timeWithSeconds: `${pad(hour24)}:${pad(minute)}:${pad(second)}`,
    time12: `${pad(hour12)}:${pad(minute)}`,
    meridiem,
    hour: hour24,
    minute,
    second,
    dateLong: calendar.weekday
      ? `${calendar.weekday}, ${day} ${monthName} ${year}`
      : short.day
        ? `${short.day} ${monthName} ${year}`
        : '',
    dateShort: short.day ? `${short.day} ${short.month} ${short.year}` : '',
    weekday: calendar.weekday ?? '',
    day,
    month: monthIndex >= 0 ? monthIndex : 0,
    year,
    timezone: SOHAM_TIME_ZONE,
    timezoneLabel: SOHAM_TIME_ZONE_LABEL,
    utcOffsetMinutes: SOHAM_UTC_OFFSET_MINUTES,
    utcOffset: 'UTC+05:30',
  };
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "14:44:05 IST, Wednesday, 18 November 2026" — one line, for labels and logs. */
export function formatSohamTime(date: Date = new Date()): string {
  const time = getSohamTime(date);
  return `${time.timeWithSeconds} ${time.timezoneLabel}, ${time.dateLong}`;
}

/**
 * Context block appended to chat requests so the model answers time and date
 * questions from SOHAM's IST clock instead of guessing (or using UTC).
 */
export function sohamTimeContext(date: Date = new Date()): string {
  const time = getSohamTime(date);
  return [
    'SOHAM_CLOCK',
    `Timezone: ${SOHAM_TIME_ZONE_NAME} (${SOHAM_TIME_ZONE_LABEL}, ${time.utcOffset}), no daylight saving.`,
    `Current time: ${time.timeWithSeconds} ${time.timezoneLabel} (${time.time12} ${time.meridiem}).`,
    `Today: ${time.dateLong}.`,
    `UTC now: ${date.toISOString().slice(0, 19).replace('T', ' ')}`,
    'Answer every question about the current time, date or day from this clock. Never guess it.',
  ].join('\n');
}

/**
 * How far apart the two clocks may be before it is worth saying out loud.
 *
 * A minute is the interesting threshold: the identity verifier allows 60 s of
 * `iat` drift (`server/middleware/user-identity.ts`), and a device whose clock
 * is off by more than that makes its own timestamps — and any token check that
 * depends on them — unreliable. Transcripts showed a stable ~59 s gap across
 * five days, which is a device clock that never synced, not a server that
 * drifted.
 */
export const CLOCK_SKEW_WARN_MS = 30_000;

/** Warn once per session — a clock problem repeats on every turn. */
let warnedAboutSkew = false;

/**
 * Time on the SOHAM server if it can be reached, otherwise IST from the
 * caller's own clock. Never throws: a network failure must not break a widget.
 */
export async function fetchSohamServerTime(timeoutMs = 4000): Promise<{
  time: SohamTime;
  /** Server clock minus this device's clock, in milliseconds. */
  offsetMs: number;
  source: 'server' | 'device';
  roundTripMs: number;
}> {
  const startedAt = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch('/api/time', {cache: 'no-store', signal: controller.signal});
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as {now?: string};
    const roundTripMs = Date.now() - startedAt;
    const serverNow = data.now ? new Date(data.now) : new Date();
    if (Number.isNaN(serverNow.getTime())) throw new Error('Invalid server time');
    // Assume the response was generated halfway through the round trip.
    const serverInstant = new Date(serverNow.getTime() + roundTripMs / 2);
    const offsetMs = serverInstant.getTime() - Date.now();
    if (Math.abs(offsetMs) >= CLOCK_SKEW_WARN_MS && !warnedAboutSkew) {
      warnedAboutSkew = true;
      console.warn(
        `[Clock] This device is ${Math.round(offsetMs / 1000)}s from the SOHAM server. ` +
        'Timestamps and sign-in checks that depend on the clock may be unreliable until it syncs.',
      );
    }
    return {
      time: getSohamTime(serverInstant),
      offsetMs,
      source: 'server',
      roundTripMs,
    };
  } catch {
    return {
      time: getSohamTime(new Date()),
      offsetMs: 0,
      source: 'device',
      roundTripMs: Date.now() - startedAt,
    };
  }
}
