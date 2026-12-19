import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ambientBlock,
  buildAmbient,
  describeGeo,
  fetchGeo,
  formatOffset,
  offsetMinutesAt,
  parseGeoPayload,
  partOfDay,
} from './ambient';
import type { GeoLocation } from './types';

const WINTER = new Date('2026-12-15T14:05:00Z');

describe('buildAmbient', () => {
  it('describes a moment in the visitor zone', () => {
    const ambient = buildAmbient(WINTER, { timeZone: 'Asia/Kolkata', locale: 'en-IN' });
    expect(ambient.weekday).toBe('Tuesday');
    expect(ambient.dateLong).toBe('15 December 2026');
    expect(ambient.timeShort).toBe('7:35 pm');
    expect(ambient.partOfDay).toBe('evening');
    expect(ambient.utcOffsetMinutes).toBe(330);
    expect(ambient.timeZone).toBe('Asia/Kolkata');
  });

  it('writes an ISO string with the local offset', () => {
    const ambient = buildAmbient(WINTER, { timeZone: 'Asia/Kolkata' });
    expect(ambient.localISO).toBe('2026-12-15T19:35:00.000+05:30');
  });

  it('uses the zone offset that applies on the day, not a constant', () => {
    expect(offsetMinutesAt(new Date('2026-01-15T12:00:00Z'), 'America/New_York')).toBe(-300);
    expect(offsetMinutesAt(new Date('2026-07-15T12:00:00Z'), 'America/New_York')).toBe(-240);
  });

  it('survives an unknown zone instead of throwing', () => {
    const ambient = buildAmbient(WINTER, { timeZone: 'Mars/Olympus' });
    expect(ambient).toBeDefined();
    expect(ambient.weekday.length).toBeGreaterThan(0);
  });

  it('carries the location it was given', () => {
    const ambient = buildAmbient(WINTER, {
      timeZone: 'Asia/Kolkata',
      location: { city: 'Mawana', region: 'Uttar Pradesh', country: 'India', approximate: true, source: 'ip' },
    });
    expect(describeGeo(ambient.location)).toBe('Mawana, Uttar Pradesh, India');
  });
});

describe('partOfDay', () => {
  it('names the blocks of the day', () => {
    expect(partOfDay(2)).toBe('late night');
    expect(partOfDay(8)).toBe('morning');
    expect(partOfDay(14)).toBe('afternoon');
    expect(partOfDay(19)).toBe('evening');
    expect(partOfDay(23)).toBe('night');
  });
});

describe('formatOffset', () => {
  it('pads both halves and keeps the sign', () => {
    expect(formatOffset(330)).toBe('+05:30');
    expect(formatOffset(-300)).toBe('-05:00');
    expect(formatOffset(0)).toBe('+00:00');
    expect(formatOffset(45)).toBe('+00:45');
  });
});

describe('describeGeo', () => {
  it('drops empty and duplicate parts', () => {
    const geo: GeoLocation = {
      city: 'Singapore',
      region: 'Singapore',
      country: 'Singapore',
      approximate: true,
      source: 'ip',
    };
    expect(describeGeo(geo)).toBe('Singapore');
    expect(describeGeo(undefined)).toBe('');
  });
});

describe('ambientBlock', () => {
  it('states the date, the zone and what the model may say about place', () => {
    const block = ambientBlock(
      buildAmbient(WINTER, {
        timeZone: 'Asia/Kolkata',
        location: { city: 'Mawana', region: 'Uttar Pradesh', country: 'India', approximate: true, source: 'ip' },
      }),
    );
    expect(block).toContain('Tuesday, 15 December 2026');
    expect(block).toContain('Asia/Kolkata');
    expect(block).toContain('around Mawana, Uttar Pradesh, India');
    expect(block).toContain('"around"');
  });

  it('tells the model to ask rather than guess when the place is unknown', () => {
    const block = ambientBlock(buildAmbient(WINTER, { timeZone: 'UTC' }));
    expect(block).toContain('unknown');
    expect(block).toContain('do not guess a city');
  });

  it('is empty when there is no ambient context at all', () => {
    expect(ambientBlock(undefined)).toBe('');
  });

  it('does not tell the model the time unless it is useful', () => {
    const block = ambientBlock(buildAmbient(WINTER, { timeZone: 'UTC' }));
    expect(block).toContain('Do not tell them the time of day');
  });
});

describe('parseGeoPayload', () => {
  it('reads a good answer', () => {
    const location = parseGeoPayload({ ok: true, city: 'Mawana', region: 'Uttar Pradesh', country: 'India', countryCode: 'in' });
    expect(location).toEqual({
      city: 'Mawana',
      region: 'Uttar Pradesh',
      country: 'India',
      countryCode: 'IN',
      timeZone: undefined,
      approximate: true,
      source: 'ip',
    });
  });

  it('refuses a failure or an empty answer', () => {
    expect(parseGeoPayload({ ok: false })).toBeUndefined();
    expect(parseGeoPayload({ ok: true })).toBeUndefined();
    expect(parseGeoPayload(null)).toBeUndefined();
    expect(parseGeoPayload('Mawana')).toBeUndefined();
  });

  it('drops absurdly long fields instead of passing them to a prompt', () => {
    const location = parseGeoPayload({ city: 'x'.repeat(500), country: 'India' });
    expect(location?.city).toBeUndefined();
    expect(location?.country).toBe('India');
  });
});

describe('fetchGeo', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns the location when the endpoint answers', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, city: 'Mawana' }), { status: 200 })));
    await expect(fetchGeo()).resolves.toMatchObject({ city: 'Mawana' });
  });

  it('returns undefined when the endpoint refuses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false }), { status: 200 })));
    await expect(fetchGeo()).resolves.toBeUndefined();
  });

  it('returns undefined when the network fails — a missing city must not fail a run', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    await expect(fetchGeo()).resolves.toBeUndefined();
  });
});
