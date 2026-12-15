/**
 * The disclosure block, checked at the level that actually matters.
 *
 * Progressive disclosure trades visibility for brevity, and the obvious way to
 * build it — not rendering the text until it is opened — would quietly remove
 * the landing page's explanatory copy from the HTML entirely. That is a real
 * cost: the text is there for the reader who wants it *and* for the crawler
 * that has to understand the page.
 *
 * So the contract is: collapsed by default, present in the markup, and wired so
 * a screen reader is told it is collapsed rather than left guessing.
 *
 * No jsdom here (the repo runs tests in the node environment), so this renders
 * to static markup and inspects the result. That covers the initial state,
 * which is what search engines and first paint both see; the open state is a
 * single `useState` flip.
 */

import {describe, expect, it} from 'vitest';
// esbuild's JSX transform here is the classic one, so React must be in scope.
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DetailToggle, SpecRow} from './landing-detail';

const DETAIL = 'The full explanation, which must survive being hidden.';

function render(element: React.ReactElement) {
  return renderToStaticMarkup(element);
}

describe('DetailToggle', () => {
  it('is collapsed on first paint', () => {
    const html = render(
      <DetailToggle>
        <p>{DETAIL}</p>
      </DetailToggle>,
    );

    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/hidden=""/);
  });

  it('keeps the detail text in the markup even while collapsed', () => {
    // If this fails, the copy vanished from the HTML and the page lost both its
    // explanatory content and its crawlable text.
    const html = render(
      <DetailToggle>
        <p>{DETAIL}</p>
      </DetailToggle>,
    );

    expect(html).toContain(DETAIL);
  });

  it('points aria-controls at the element it toggles', () => {
    const html = render(
      <DetailToggle>
        <p>{DETAIL}</p>
      </DetailToggle>,
    );

    const controls = html.match(/aria-controls="([^"]+)"/)?.[1];
    expect(controls, 'toggle is missing aria-controls').toBeTruthy();
    expect(html).toContain(`id="${controls}"`);
  });

  it('is a real button, not a clickable div', () => {
    const html = render(<DetailToggle>{DETAIL}</DetailToggle>);
    expect(html).toMatch(/<button[^>]*type="button"/);
  });

  it('labels itself, so the open state means something', () => {
    const html = render(<DetailToggle summary="What that means">{DETAIL}</DetailToggle>);
    expect(html).toContain('What that means');
  });
});

describe('SpecRow', () => {
  it('renders each spec as a labelled value', () => {
    const html = render(<SpecRow specs={[{label: 'Sources', value: 'Cited'}]} />);

    expect(html).toContain('<dt');
    expect(html).toContain('Sources');
    expect(html).toContain('<dd');
    expect(html).toContain('Cited');
  });

  it('renders nothing rather than an empty list', () => {
    // A stray empty <dl> adds a gap under the card with no content in it.
    expect(render(<SpecRow specs={[]} />)).toBe('');
  });
});
