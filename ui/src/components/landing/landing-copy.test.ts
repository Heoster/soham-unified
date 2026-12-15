/**
 * Copy discipline for the landing page.
 *
 * These are not style preferences. Each one encodes a failure mode that was
 * actually present on the page and made it unreadable:
 *
 *   • 42-word hero lead-in            → a paragraph nobody finishes
 *   • 40-word card descriptions       → cards that read as paragraphs
 *   • 65-word FAQ answers             → a wall inside the one thing the reader
 *                                       actively asked to open
 *
 * A limit that is only written in a comment gets relaxed the first time someone
 * has "just one more thing" to add. Written as a test, adding it is a decision
 * rather than an accident.
 */

import {describe, expect, it} from 'vitest';
import {DATA_POINTS, FEATURES, STEPS, TOOLS} from './landing-copy';
import {buildLandingFaqs} from './landing-content';

/** Words in a string, ignoring punctuation. */
const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/** A lead is one glance. Past this it stops being scannable. */
const MAX_LEAD_WORDS = 10;

/** A card title is two or three words. */
const MAX_TITLE_WORDS = 4;

/** Two specs per card; a third turns the row into a table. */
const MAX_SPECS = 2;

/** An accordion answer is a short answer, not an explanation. */
const MAX_ANSWER_WORDS = 30;

describe('feature copy', () => {
  it('keeps every lead to one scannable line', () => {
    for (const feature of FEATURES) {
      expect(words(feature.lead), `${feature.title}: "${feature.lead}"`).toBeLessThanOrEqual(
        MAX_LEAD_WORDS,
      );
    }
  });

  it('keeps every title to a phrase', () => {
    for (const feature of FEATURES) {
      expect(words(feature.title), feature.title).toBeLessThanOrEqual(MAX_TITLE_WORDS);
    }
  });

  it('never renders more than two specs', () => {
    for (const feature of FEATURES) {
      expect(feature.specs?.length ?? 0, feature.title).toBeLessThanOrEqual(MAX_SPECS);
    }
  });

  it('still keeps the full explanation available, not deleted', () => {
    // The point of the change was to move detail, not remove it. If a card has
    // no detail, the sentence was dropped rather than deferred.
    for (const feature of FEATURES) {
      expect(feature.detail.length, feature.title).toBeGreaterThan(feature.lead.length);
    }
  });

  it('gives every card something concrete: an example or a spec', () => {
    // Adjectives do not survive a four-second visit; a command or a number does.
    for (const feature of FEATURES) {
      const concrete = Boolean(feature.example) || (feature.specs?.length ?? 0) > 0;
      expect(concrete, `${feature.title} has neither an example nor a spec`).toBe(true);
    }
  });
});

describe('step and tool copy', () => {
  it('keeps steps to a single line each', () => {
    for (const step of STEPS) {
      expect(words(step.lead), step.title).toBeLessThanOrEqual(MAX_LEAD_WORDS);
    }
  });

  it('keeps tools to a single line each', () => {
    for (const tool of TOOLS) {
      expect(words(tool.lead), tool.title).toBeLessThanOrEqual(MAX_LEAD_WORDS);
    }
  });

  it('keeps data points to a single line, with detail behind a tap', () => {
    for (const point of DATA_POINTS) {
      expect(words(point.lead), point.title).toBeLessThanOrEqual(MAX_LEAD_WORDS);
      // Privacy is the one place less text is a real cost, so the explanation
      // must still exist in full.
      expect(point.detail.length, point.title).toBeGreaterThan(60);
    }
  });
});

describe('FAQ copy', () => {
  /*
   * Built from the real stats rather than a fixture: this is the exact list the
   * FAQPage structured data is generated from, so a limit enforced here is a
   * limit enforced on what search engines are told as well as what is rendered.
   */
  const FAQS = buildLandingFaqs({
    total: 7,
    providers: [{id: 'groq', name: 'Groq', models: ['a', 'b', 'c']}],
  } as unknown as Parameters<typeof buildLandingFaqs>[0]);

  it('answers in two sentences at most', () => {
    for (const faq of FAQS) {
      expect(words(faq.answer), faq.question).toBeLessThanOrEqual(MAX_ANSWER_WORDS);
    }
  });

  it('phrases every question as a question', () => {
    for (const faq of FAQS) {
      expect(faq.question.endsWith('?'), faq.question).toBe(true);
    }
  });

  it('has no duplicate questions', () => {
    const seen = new Set(FAQS.map(faq => faq.question));
    expect(seen.size).toBe(FAQS.length);
  });
});
