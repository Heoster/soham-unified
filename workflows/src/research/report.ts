/**
 * Markdown rendering — the last step, and the only place citations are created.
 *
 * Two rules, both structural rather than stylistic:
 *
 *  1. **No links from the model.** Every `[n]` in the body was written by
 *     `assemblePhase` from a claim's `sourceUrl`, and every URL in the source list
 *     is a page this run actually read. A model cannot introduce a citation
 *     because it never writes one.
 *  2. **The caveats are part of the report, not a footnote.** Weak evidence and
 *     failed fetches sit above the source list, in the same document, because a
 *     reader who stops after the conclusion should still see what it rests on.
 */

import type { ResearchReport } from './types';

/** Human-readable depth labels. */
const DEPTH_LABEL = { quick: 'quick brief', standard: 'standard report', deep: 'deep report' } as const;

export function renderReport(report: ResearchReport, planCaveats: string[] = []): string {
  const lines: string[] = [];
  const { stats } = report;

  lines.push(`# ${report.question}`, '');
  if (report.intent) lines.push(`_${report.intent}_`, '');

  lines.push(
    [
      `**${DEPTH_LABEL[report.depth]}**`,
      `${stats.pagesRead} page${stats.pagesRead === 1 ? '' : 's'} read`,
      `${stats.claimsExtracted} claim${stats.claimsExtracted === 1 ? '' : 's'} verified`,
      `${stats.claimsCorroborated} corroborated by two or more sources`,
      `${report.citations.length} source${report.citations.length === 1 ? '' : 's'} cited`,
    ].join(' · '),
    '',
  );

  for (const section of report.sections) {
    lines.push(`## ${section.heading}`, '', section.body.trim(), '');
  }

  const weakPoints = [
    ...report.uncertainties,
    ...planCaveats.map(caveat => `Planning caveat: ${caveat}`),
    ...report.warnings,
  ];

  if (weakPoints.length > 0) {
    lines.push('## Where this is weak', '');
    for (const point of weakPoints) lines.push(`- ${point}`);
    lines.push('');
  }

  lines.push('## Sources', '');
  if (report.citations.length === 0) {
    lines.push('_No sources were cited._', '');
  } else {
    for (const citation of report.citations) {
      const via = citation.via ? ` (via ${citation.via})` : '';
      lines.push(`${citation.index}. [${citation.title}](${citation.url})${via}`);
    }
    lines.push('');
  }

  lines.push('## How this was produced', '');
  lines.push(
    `Searched ${stats.searches} queries, read ${stats.pagesRead} of them${
      stats.pagesFailed > 0 ? ` (${stats.pagesFailed} could not be read)` : ''
    }, and asked the model ${stats.modelCalls} times.`,
  );
  lines.push(
    'Every claim kept here was checked against the page it cites: the quoted text has to appear in that page. ' +
      `${stats.claimsExtracted} claims passed` +
      (stats.claimsDropped > 0
        ? `, ${stats.claimsDropped} were discarded because their quote was not in the source.`
        : '.'),
  );
  if (stats.claimsConflicted > 0) {
    lines.push(
      `${stats.claimsConflicted} claim${stats.claimsConflicted === 1 ? ' is' : 's are'} disputed between sources; ${
        stats.claimsConflicted === 1 ? 'it is' : 'they are'
      } marked rather than resolved, because nothing in the sources settles the difference.`,
    );
  }
  lines.push('');
  lines.push(`_Run finished ${report.completedAt} in ${(stats.elapsedMs / 1000).toFixed(1)}s._`);

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

/**
 * A short form for logs and for callers that only want a headline: the first
 * paragraph of the first section, without citation markers.
 */
export function summarise(report: ResearchReport, maxChars = 400): string {
  const first = report.sections[0]?.body ?? '';
  const plain = first.replace(/\{\{[^}]+\}\}/g, '').replace(/\[\d+\]/g, '').replace(/\s+/g, ' ').trim();
  return plain.length <= maxChars ? plain : `${plain.slice(0, maxChars - 1)}…`;
}
