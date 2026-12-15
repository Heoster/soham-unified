'use client';

import * as React from 'react';

/**
 * Icons-only / off-screen breakpoints, separate from `useIsMobile`.
 *
 * `useIsMobile` (768px) drives layout decisions across the whole app, so
 * changing it moves things that have nothing to do with the sidebar. The
 * sidebar has its own threshold: below 1024px a permanently-open 280px rail
 * leaves too little room for the conversation, so it becomes an overlay drawer
 * there instead (B.1 of the UI spec).
 */
const COMPACT_BREAKPOINT = 1024;

function useMediaQuery(query: string) {
  const [matches, setMatches] = React.useState(false);

  React.useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

/** True when the viewport is too narrow for a docked sidebar. */
export function useIsCompact() {
  return useMediaQuery(`(max-width: ${COMPACT_BREAKPOINT - 1}px)`);
}

/** True on pointer-coarse devices, for touch-specific spacing decisions. */
export function useIsTouch() {
  return useMediaQuery('(pointer: coarse)');
}
