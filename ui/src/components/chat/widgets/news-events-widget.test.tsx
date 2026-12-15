/**
 * The two new widgets, checked at the level that matters: the markup they
 * produce.
 *
 * No jsdom — the suite runs in the node environment — so these render to static
 * markup and inspect it. That covers what a reader (and a screen reader) gets on
 * first paint, which is the whole contract: a card per headline, a real anchor
 * out of the app, an honest age, and nothing invented for a story whose date is
 * unknown.
 */

import { describe, expect, it } from 'vitest';
// esbuild's JSX transform here is the classic one, so React must be in scope.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NewsWidget } from './news-widget';
import { EventsWidget } from './events-widget';


describe('NewsWidget', () => {
  const items = [
    {
      title: 'Parliament passes the data bill',
      url: 'https://www.thehindu.com/news/bill',
      publisher: 'thehindu.com',
      publishedAt: Date.parse('2026-12-15T07:00:00Z'),
    },
    { title: 'Undated story', url: 'https://example.com/undated', publisher: 'example.com' },
  ];

  it('renders one real, safe link per headline', () => {
    const html = renderToStaticMarkup(
      <NewsWidget items={items} query="top headlines in india" fetchedAt="2026-12-15T10:00:00.000Z" />,
    );

    expect(html).toContain('Parliament passes the data bill');
    expect(html).toContain('href="https://www.thehindu.com/news/bill"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('2 headlines');
  });

  it('shows an age only when the story has a date', () => {
    const html = renderToStaticMarkup(
      <NewsWidget items={items} fetchedAt="2026-12-15T10:00:00.000Z" />,
    );

    // Measured from `fetchedAt`, not from when this happens to render.
    expect(html).toContain('3h ago');
    expect(html).toContain('Undated story');
    // "just now" on a story with no date would be a claim nobody can check.
    expect(html).not.toContain('just now');
  });

  it('renders nothing when there are no items', () => {
    expect(renderToStaticMarkup(<NewsWidget items={[]} />)).toBe('');
  });
});

describe('EventsWidget', () => {
  it('renders a date chip, the relative label and the detail', () => {
    const html = renderToStaticMarkup(
      <EventsWidget
        items={[
          { title: 'Entrance exam', dateISO: '2026-12-20', dateLabel: '20 December 2026', timeLabel: '9 am', detail: 'Hall ticket required' },
        ]}
      />,
    );

    expect(html).toContain('Entrance exam');
    expect(html).toContain('>20<');
    expect(html).toContain('Dec');
    expect(html).toContain('9 am');
    expect(html).toContain('Hall ticket required');
    expect(html).toContain('1 date');
  });

  it('renders nothing for an empty agenda', () => {
    expect(renderToStaticMarkup(<EventsWidget items={[]} />)).toBe('');
  });
});

