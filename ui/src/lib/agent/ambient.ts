/**
 * Ambient context: what a good assistant knows without being told.
 *
 * ── Why this is not a tool ─────────────────────────────────────────────────
 *
 * "What time is it" and "roughly where are you" are not questions the model
 * should have to spend a step on. A study plan written at 11 pm should not tell
 * someone to start a three-hour revision block; a weather question about "today"
 * needs the date. So the time, date, timezone and (coarse) location are folded
 * into every system prompt as a short block, and `time_now` / `location` exist
 * only for when a long run needs a refresh.
 *
 * ── Privacy ───────────────────────────────────────────────────────────────
 *
 * Location comes from the visitor's request IP, resolved by our own server, and
 * it is deliberately city-level. It is never stored, never attached to a session
 * and never sent to a model provider as anything but the few words in the prompt.
 * The prompt also tells the model to say "around" — an IP is a neighbourhood, not
 * a position, and a wrong precise claim is worse than a vague right one.
 *
 * ── Determinism ───────────────────────────────────────────────────────────
 *
 * Every function takes the clock in as an argument. Nothing here calls `Date.now()`
 * on its own, which is what makes the block testable and what stops two agents in
 * the same run from disagreeing about the time.
 */

import type { AmbientContext, GeoLocation } from './types';

const FALLBACK_TIME_ZONE = 'UTC';

/** The visitor's zone, or UTC when the environment cannot report one. */
export function detectTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || FALLBACK_TIME_ZONE;
  } catch {
    return FALLBACK_TIME_ZONE;
  }
}

export function detectLocale(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || 'en-IN';
  } catch {
    return 'en-IN';
  }
}

/**
 * The zone's offset in minutes at a given instant.
 *
 * Timezone offsets are not constants — India has none, but a browser in London
 * crosses BST twice a year. Formatting the same instant in the target zone and
 * reading it back as if it were UTC gives the offset that applies *now*, which is
 * the only one the prompt needs.
 */
export function offsetMinutesAt(date: Date, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(date);

    const map: Record<string, string> = {};
    for (const part of parts) {
      if (part.type !== 'literal') map[part.type] = part.value;
    }

    const hour = Number(map.hour) % 24;
    const asIfUtc = Date.UTC(
      Number(map.year),
      Number(map.month) - 1,
      Number(map.day),
      Number.isFinite(hour) ? hour : 0,
      Number(map.minute ?? 0),
      Number(map.second ?? 0),
    );
    return Math.round((asIfUtc - date.getTime()) / 60_000);
  } catch {
    return 0;
  }
}

/** `+05:30` — a form both people and models read correctly. */
export function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const absolute = Math.abs(minutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, '0');
  const rest = String(absolute % 60).padStart(2, '0');
  return `${sign}${hours}:${rest}`;
}

function localHour(date: Date, timeZone: string): number {
  try {
    const formatted = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hour12: false }).format(date);
    const hour = Number(formatted.replace(/[^0-9]/g, ''));
    return Number.isFinite(hour) ? hour % 24 : date.getUTCHours();
  } catch {
    return date.getUTCHours();
  }
}

export function partOfDay(hour: number): AmbientContext['partOfDay'] {
  if (hour < 5) return 'late night';
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  if (hour < 21) return 'evening';
  return 'night';
}

export interface BuildAmbientOptions {
  timeZone?: string;
  locale?: string;
  location?: GeoLocation;
}

export function buildAmbient(now: Date, options: BuildAmbientOptions = {}): AmbientContext {
  const timeZone = options.timeZone || detectTimeZone();
  const locale = options.locale || detectLocale();
  const offset = offsetMinutesAt(now, timeZone);

  /**
   * Format in the visitor's zone, falling back to UTC if the zone name is one
   * ICU does not know (a stale browser, an exotic alias). A wrong clock is a
   * nuisance; a thrown error here would take down the whole console.
   */
  const zone = (style: Intl.DateTimeFormatOptions): string => {
    try {
      return new Intl.DateTimeFormat('en-IN', { ...style, timeZone }).format(now);
    } catch {
      return new Intl.DateTimeFormat('en-IN', { ...style, timeZone: FALLBACK_TIME_ZONE }).format(now);
    }
  };

  const dateLong = zone({ day: 'numeric', month: 'long', year: 'numeric' });
  const timeShort = zone({ hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();
  const weekday = zone({ weekday: 'long' });
  const hour = localHour(now, timeZone);

  const localISO = new Date(now.getTime() + offset * 60_000).toISOString().replace('Z', formatOffset(offset));

  return {
    capturedAt: now.getTime(),
    localISO,
    timeZone,
    locale,
    utcOffsetMinutes: offset,
    weekday,
    dateLong,
    timeShort,
    partOfDay: partOfDay(hour),
    location: options.location,
  };
}

/** "Mawana, Uttar Pradesh, India" — most specific thing first, no duplicates. */
export function describeGeo(geo: GeoLocation | undefined): string {
  if (!geo) return '';
  const parts = [geo.city, geo.region, geo.country].filter(
    (part, index, all): part is string => Boolean(part) && all.indexOf(part) === index,
  );
  return parts.join(', ');
}

/**
 * The block that goes into every system prompt.
 *
 * Four lines at most, because it is appended to every call in a run and a hundred
 * tokens of boilerplate is a hundred tokens the task does not get. It states what
 * it does not know as clearly as what it knows — a model told "location unknown"
 * asks, while a model told nothing invents a city.
 */
export function ambientBlock(ambient: AmbientContext | undefined): string {
  if (!ambient) return '';
  const place = describeGeo(ambient.location);

  return [
    '## Now',
    `It is ${ambient.weekday}, ${ambient.dateLong}, ${ambient.timeShort} for the person you are talking to`,
    `(${ambient.timeZone}, UTC${formatOffset(ambient.utcOffsetMinutes)}) — ${ambient.partOfDay}.`,
    place
      ? `They are somewhere around ${place}, from their network address. Say "around" if you mention it; never present it as an address or ask them to confirm it.`
      : 'Their location is unknown: do not guess a city, and ask only if the answer genuinely depends on it.',
    'Dates and deadlines you compute start from that date. Do not tell them the time of day unless they ask — use it to judge what is realistic right now.',
  ].join('\n');
}

/* ─── The endpoints this reads from ───────────────────────────────────────── */

const GEO_TIMEOUT_MS = 4_000;

/**
 * A geo field, or nothing.
 *
 * Length is a rejection, not a truncation: a 500-character "city" is a malformed
 * answer, and a truncated one would look like a plausible place name.
 */
function asString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= 80 ? trimmed : undefined;
}

/** Validate whatever the geo endpoint returned. Anything odd is dropped, not trusted. */
export function parseGeoPayload(value: unknown): GeoLocation | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.ok === false) return undefined;

  const location: GeoLocation = {
    city: asString(raw.city),
    region: asString(raw.region),
    country: asString(raw.country),
    countryCode: asString(raw.countryCode)?.toUpperCase().slice(0, 2),
    timeZone: asString(raw.timeZone),
    approximate: true,
    source: 'ip',
  };

  return location.city || location.region || location.country ? location : undefined;
}

/**
 * Ask our own server where the visitor's network says they are.
 *
 * Never throws and never blocks a run: a missing location costs the prompt one
 * line, while a failed geo lookup that rejects would cost the whole session.
 */
export async function fetchGeo(signal?: AbortSignal): Promise<GeoLocation | undefined> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), GEO_TIMEOUT_MS);
  const onAbort = () => timeout.abort();
  signal?.addEventListener('abort', onAbort);

  try {
    const response = await fetch('/api/agent/geo', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: timeout.signal,
    });
    if (!response.ok) return undefined;
    return parseGeoPayload(await response.json());
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
