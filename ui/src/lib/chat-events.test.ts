import { describe, expect, it } from 'vitest';
import { eventChip, eventDayLabel, eventsFromReply, findEventDate, findEventTime } from './chat-events';
import { eventsWidgetFromReply } from './chat-widgets';

/** A fixed "today": Monday 15 December 2026, 10:00 UTC. */
const NOW = Date.parse('2026-12-15T10:00:00Z');

describe('findEventDate', () => {
  it('reads the date formats people actually write', () => {
    expect(findEventDate('20 December 2026', NOW)?.date.toISOString().slice(0, 10)).toBe('2026-12-20');
    expect(findEventDate('20 Dec 2026', NOW)?.date.toISOString().slice(0, 10)).toBe('2026-12-20');
    expect(findEventDate('December 20, 2026', NOW)?.date.toISOString().slice(0, 10)).toBe('2026-12-20');
    expect(findEventDate('2026-12-20', NOW)?.date.toISOString().slice(0, 10)).toBe('2026-12-20');
    expect(findEventDate('20/12/2026', NOW)?.date.toISOString().slice(0, 10)).toBe('2026-12-20');
  });

  it('treats a day-first numeric date as day-first', () => {
    // 05/01/2026 is 5 January in India, not 1 May.
    expect(findEventDate('05/01/2026', NOW)?.date.toISOString().slice(0, 10)).toBe('2026-01-05');
  });

  it('rolls a yearless date forward instead of into the past', () => {
    expect(findEventDate('5 January', NOW)?.date.toISOString()).toContain('2027-01-05');
    expect(findEventDate('20 December', NOW)?.date.toISOString()).toContain('2026-12-20');
  });

  it('understands the relative words', () => {
    expect(findEventDate('Today', NOW)?.date.toISOString().slice(0, 10)).toBe('2026-12-15');
    expect(findEventDate('tomorrow', NOW)?.date.toISOString().slice(0, 10)).toBe('2026-12-16');
  });

  it('rejects impossible dates rather than rolling them over', () => {
    expect(findEventDate('31 February 2026', NOW)).toBeNull();
    expect(findEventDate('no date here', NOW)).toBeNull();
  });

  it('reads a time on the same line', () => {
    expect(findEventTime('Match starts at 7:30 pm IST')).toBe('7:30 pm');
    expect(findEventTime('Doors open 19:00')).toBe('19:00');
    expect(findEventTime('all day')).toBeUndefined();
  });
});

describe('eventsFromReply', () => {
  it('turns a dated list into an agenda, oldest first', () => {
    const reply = [
      'Here is the week ahead:',
      '- 22 December 2026 — winter session begins',
      '- Tomorrow: results announced at 10 am',
      '- 20 Dec 2026: entrance exam',
    ].join('\n');

    const events = eventsFromReply(reply, NOW);
    expect(events.map(event => event.dateISO)).toEqual(['2026-12-16', '2026-12-20', '2026-12-22']);
    expect(events[0].title).toBe('results announced at 10 am');
    expect(events[0].timeLabel).toBe('10 am');
    expect(events[1].title).toBe('entrance exam');
    expect(events[2].title).toBe('winter session begins');
  });

  it('reads dated table rows', () => {
    const reply = [
      '| Date | Event | Venue |',
      '|---|---|---|',
      '| 20 Jan 2027 | Republic Day parade | Kartavya Path |',
      '| 26 Jan 2027 | Flag hoisting | Red Fort |',
    ].join('\n');

    const events = eventsFromReply(reply, NOW);
    expect(events).toHaveLength(2);
    expect(events[0].dateISO).toBe('2027-01-20');
    expect(events[0].title).toContain('Republic Day parade');
    expect(events[0].title).toContain('Kartavya Path');
  });

  it('ignores dates in prose — a claim is not an agenda', () => {
    const prose = 'The bill was passed on 12 December 2025 after a long debate that began in 2019.';
    expect(eventsFromReply(prose, NOW)).toEqual([]);
  });

  it('keeps an explicit date from yesterday, drops older history and old words', () => {
    const reply = [
      '- 10 December 2026 — already gone',
      '- 14 December 2026 — the deadline passed',
      '- Yesterday — history, not an agenda',
      '- Today — the window opens',
    ].join('\n');
    const events = eventsFromReply(reply, NOW);
    // A date two days back still parses (so "today's list" survives a timezone
    // wobble), but the word "yesterday" is deliberately not forward-looking.
    expect(events.map(event => event.dateISO)).toEqual(['2026-12-14', '2026-12-15']);
  });

  it('caps the agenda and dedupes the same row', () => {
    const reply = Array.from({ length: 10 }, (_, i) => `- ${20 + i} December 2026 — event ${i}`).join('\n');
    expect(eventsFromReply(reply, NOW)).toHaveLength(6);

    const duplicate = ['- 20 December 2026 — exam', '- 20 December 2026 — exam'].join('\n');
    expect(eventsFromReply(duplicate, NOW)).toHaveLength(1);
  });

  it('returns nothing for an empty or oversized reply', () => {
    expect(eventsFromReply('', NOW)).toEqual([]);
    expect(eventsFromReply('x'.repeat(70_000), NOW)).toEqual([]);
  });

  it('builds a widget only when there is an agenda', () => {
    expect(eventsWidgetFromReply('Nothing dated here.', NOW)).toBeNull();
    const widget = eventsWidgetFromReply('- 20 December 2026 — exam', NOW);
    expect(widget?.type).toBe('events');
    expect(widget?.items).toHaveLength(1);
  });
});

describe('event labels', () => {
  it('names the near days and formats the chip', () => {
    expect(eventDayLabel('2026-12-15', NOW)).toBe('Today');
    expect(eventDayLabel('2026-12-16', NOW)).toBe('Tomorrow');
    expect(eventDayLabel('2026-12-14', NOW)).toBe('Yesterday');
    expect(eventDayLabel('2026-12-19', NOW)).toBe('in 4 days');
    expect(eventDayLabel('2027-03-02', NOW)).toMatch(/Mar/);

    expect(eventChip('2026-12-20')).toEqual({ day: '20', month: 'Dec' });
    expect(eventChip('nonsense')).toEqual({ day: '--', month: '--' });
  });
});
