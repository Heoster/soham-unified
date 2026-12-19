/**
 * A palette is a claim about legibility. These tests hold it to that.
 *
 * The failure mode this prevents is quiet: pick ten pleasant hexes, ship them,
 * then discover six months later that every muted caption on a tinted panel was
 * 3.9:1 and nobody noticed because the people who built it have good monitors.
 */

import { describe, expect, it } from 'vitest';

import { BRAND_PALETTES, contrastRatio, totalShare, weakestPair } from './brand-palettes';

describe('brand palettes', () => {
  it('offers ten distinct options', () => {
    expect(BRAND_PALETTES).toHaveLength(10);
    expect(new Set(BRAND_PALETTES.map(palette => palette.id)).size).toBe(10);
    expect(new Set(BRAND_PALETTES.map(palette => palette.name)).size).toBe(10);
  });

  it('gives every palette a spread whose shares add up to 100', () => {
    for (const palette of BRAND_PALETTES) {
      expect(totalShare(palette), `${palette.name} shares`).toBe(100);
    }
  });

  it('keeps every palette dominated by its surface, not its accent', () => {
    /*
     * The 60/30/10 instinct, stated as an assertion: the largest role is a
     * surface, and primary + accent + signal never exceed a third of the screen.
     * A palette that violates this is a poster, not a UI.
     */
    for (const palette of BRAND_PALETTES) {
      const [largest] = [...palette.roles].sort((a, b) => b.share - a.share);
      expect(['surface', 'surface-alt'], `${palette.name} dominant role`).toContain(largest.role);

      const loud = palette.roles
        .filter(role => ['primary', 'accent', 'signal'].includes(role.role))
        .reduce((sum, role) => sum + role.share, 0);
      expect(loud, `${palette.name} accent weight`).toBeLessThanOrEqual(33);
    }
  });

  it('meets the contrast floor on every documented pair', () => {
    for (const palette of BRAND_PALETTES) {
      for (const pair of palette.pairs) {
        const ratio = contrastRatio(pair.fg, pair.bg);
        expect(ratio, `${palette.name} — ${pair.label} (${pair.fg} on ${pair.bg})`).toBeGreaterThanOrEqual(
          pair.min,
        );
      }
    }
  });

  it('reports its weakest pair, so the UI can show the real number', () => {
    for (const palette of BRAND_PALETTES) {
      const worst = weakestPair(palette);
      expect(worst.ratio).toBeGreaterThanOrEqual(worst.min);
      expect(worst.label).not.toBe('');
    }
  });

  it('computes the WCAG extremes correctly', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBe(21);
    expect(contrastRatio('#FFFFFF', '#FFFFFF')).toBe(1);
    // Order must not matter.
    expect(contrastRatio('#B8500A', '#FFFFFF')).toBe(contrastRatio('#FFFFFF', '#B8500A'));
  });
});
