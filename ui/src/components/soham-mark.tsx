'use client';

import { cn } from '@/lib/utils';

interface SohamMarkProps {
  /** Rendered size in pixels (square). */
  size?: number;
  /** Extra classes on the wrapper. */
  className?: string;
  /**
   * Draw the three arcs on mount, like a hand tracing the mark.
   * Honours prefers-reduced-motion — the mark simply appears.
   */
  animated?: boolean;
  /** Delay before the draw starts, in ms. */
  delay?: number;
  /** Accessible name. Pass null when a neighbouring heading already says it. */
  title?: string | null;
}

/**
 * The SOHAM mark, inlined.
 *
 * The same paths as /soham-logo.svg, but as DOM rather than a file so the
 * strokes can be animated — the logo is three open arcs, which happens to be
 * exactly the shape a stroke-dashoffset draw works on. Loading the SVG through
 * <img> would make its internals unreachable, and duplicating the asset means
 * one of them will drift.
 *
 * Gradient ids are per-instance because two of these on one page would
 * otherwise both resolve `url(#...)` to whichever rendered first.
 */
export function SohamMark({
  size = 32,
  className,
  animated = false,
  delay = 0,
  title = 'SOHAM',
}: SohamMarkProps) {
  // Stable enough for a client component; the mark is never in a list.
  const uid = `soham-mark-${size}${animated ? '-a' : ''}`;
  const orange = `${uid}-orange`;
  const green = `${uid}-green`;
  const blue = `${uid}-blue`;
  const clip = `${uid}-clip`;

  const arc = (stroke: string, d: string, index: number) => (
    <path
      key={d}
      d={d}
      stroke={`url(#${stroke})`}
      pathLength={animated ? 1 : undefined}
      className={animated ? 'soham-mark-arc' : undefined}
      style={animated ? { animationDelay: `${delay + index * 130}ms` } : undefined}
    />
  );

  return (
    <svg
      viewBox="0 0 1024 1024"
      width={size}
      height={size}
      className={cn('shrink-0', animated && 'soham-mark', className)}
      role={title ? 'img' : 'presentation'}
      aria-label={title ?? undefined}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <defs>
        <linearGradient id={orange} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FF7A00" />
          <stop offset="100%" stopColor="#FF9A2B" />
        </linearGradient>
        <linearGradient id={green} x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#A8E400" />
          <stop offset="100%" stopColor="#C7F123" />
        </linearGradient>
        <linearGradient id={blue} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#75C6DD" />
          <stop offset="100%" stopColor="#9ADAEA" />
        </linearGradient>
        <clipPath id={clip}>
          <rect x="512" y="0" width="512" height="1024" />
        </clipPath>
      </defs>

      <g fill="none" strokeWidth="112" strokeLinecap="round" strokeLinejoin="round">
        {arc(orange, 'M 255 170 C 445 185 660 325 830 650', 0)}
        {arc(green, 'M 235 800 C 210 555 305 380 420 255', 1)}
        {arc(blue, 'M 260 640 C 470 725 700 760 880 595', 2)}
        {/* Orange over blue on the right — the loop closure. */}
        <path
          d="M 255 170 C 445 185 660 325 830 650"
          stroke={`url(#${orange})`}
          clipPath={`url(#${clip})`}
          pathLength={animated ? 1 : undefined}
          className={animated ? 'soham-mark-arc' : undefined}
          style={animated ? { animationDelay: `${delay + 390}ms` } : undefined}
        />
      </g>
    </svg>
  );
}
