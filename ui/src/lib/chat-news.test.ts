import { describe, expect, it } from 'vitest';
import { MAX_NEWS_ITEMS, newsAge, readNews, readNewsItem } from './chat-news';
import { newsWidgetFromDigest } from './chat-widgets';

const NOW = Date.parse('2026-12-15T10:00:00Z');

const wire = {
  query: "today's top headlines in india",
  fetchedAt: '2026-12-15T10:00:00.000Z',
  items: [
    { title: 'Parliament passes the bill', url: 'https://www.thehindu.com/news/bill', publisher: 'thehindu.com', publishedAt: Date.parse('2026-12-15T07:00:00Z') },
    { title: 'Crop estimate revised', url: 'https://indianexpress.com/article/crops', publishedAt: Date.parse('2026-12-13T00:00:00Z') },
  ],
};

describe('readNews', () => {
  it('keeps a well-formed digest and its metadata', () => {
    const news = readNews(wire, NOW);
    expect(news).not.toBeNull();
    expect(news?.query).toBe("today's top headlines in india");
    expect(news?.fetchedAt).toBe('2026-12-15T10:00:00.000Z');
    expect(news?.items).toHaveLength(2);
    expect(news?.items[0].publisher).toBe('thehindu.com');
  });

  it('fills a missing publisher from the host so a card is never blank', () => {
    const news = readNews(wire, NOW);
    expect(news?.items[1].publisher).toBe('indianexpress.com');
  });

  it('drops non-http entries and unparseable payloads', () => {
    expect(readNews(null, NOW)).toBeNull();
    expect(readNews({ items: 'nope' }, NOW)).toBeNull();
    expect(readNews({ items: [{ title: 'x', url: 'javascript:alert(1)' }] }, NOW)).toBeNull();
    expect(readNews({ items: [{ title: 'x', url: 'not a url' }] }, NOW)).toBeNull();
    expect(readNews({ items: [] }, NOW)).toBeNull();
  });

  it('dedupes by URL, ignoring a trailing slash', () => {
    const news = readNews(
      {
        items: [
          { title: 'One', url: 'https://example.com/story' },
          { title: 'One again', url: 'https://example.com/story/' },
        ],
      },
      NOW,
    );
    expect(news?.items).toHaveLength(1);
  });

  it('caps the list at the server cap, whatever the client is handed', () => {
    const news = readNews(
      { items: Array.from({ length: 40 }, (_, i) => ({ title: `Story ${i}`, url: `https://example.com/${i}` })) },
      NOW,
    );
    expect(news?.items).toHaveLength(MAX_NEWS_ITEMS);
  });

  it('refuses an implausible publication time instead of rendering it', () => {
    expect(readNewsItem({ title: 'Future', url: 'https://example.com/a', publishedAt: NOW + 86_400_000 }, NOW)?.publishedAt).toBeUndefined();
    expect(readNewsItem({ title: 'Ancient', url: 'https://example.com/b', publishedAt: 1 }, NOW)?.publishedAt).toBeUndefined();
    const ok = readNewsItem({ title: 'Real', url: 'https://example.com/c', publishedAt: NOW - 3_600_000 }, NOW);
    expect(ok?.publishedAt).toBe(NOW - 3_600_000);
  });

  it('never lets a title or publisher run away with the layout', () => {
    const item = readNewsItem(
      { title: 'T'.repeat(500), url: 'https://example.com/x', publisher: 'P'.repeat(500) },
      NOW,
    );
    expect(item?.title.length).toBeLessThanOrEqual(200);
    expect(item?.publisher.length).toBeLessThanOrEqual(80);
  });
});

describe('newsAge', () => {
  it('describes ages honestly and stays quiet when there is no date', () => {
    expect(newsAge(undefined, NOW)).toBe('');
    expect(newsAge(NOW - 30_000, NOW)).toBe('just now');
    expect(newsAge(NOW - 5 * 60_000, NOW)).toBe('5m ago');
    expect(newsAge(NOW - 3 * 3_600_000, NOW)).toBe('3h ago');
    expect(newsAge(NOW - 26 * 3_600_000, NOW)).toBe('yesterday');
    expect(newsAge(NOW - 4 * 86_400_000, NOW)).toBe('4 days ago');
    expect(newsAge(NOW - 40 * 86_400_000, NOW)).toBe('5w ago');
  });
});

describe('newsWidgetFromDigest', () => {
  it('builds a widget only when there are renderable items', () => {
    expect(newsWidgetFromDigest(null)).toBeNull();
    expect(newsWidgetFromDigest({ items: [] })).toBeNull();
    const widget = newsWidgetFromDigest(readNews(wire, NOW));
    expect(widget?.type).toBe('news');
    expect(widget?.items).toHaveLength(2);
    expect(widget?.query).toContain('headlines');
  });

  it('drops a non-http item that slipped past the reader', () => {
    const widget = newsWidgetFromDigest({
      items: [
        { title: 'Bad', url: 'javascript:alert(1)' },
        { title: 'Good', url: 'https://example.com/ok', publisher: 'example.com' },
      ],
    });
    expect(widget?.items).toHaveLength(1);
    expect(widget?.items[0].url).toBe('https://example.com/ok');
  });
});
