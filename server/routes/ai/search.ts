/**
 * POST /api/ai/search
 * ════════════════════════════════════════════════════════════════════════════
 * SOHAM Search Endpoint — Full 6-Step Pipeline
 *
 * Sources:
 *   Tavily / You.com / Brave / SerpApi / Jina / Firecrawl (optional search providers)
 *   GNews / NewsAPI.org / Google News RSS (news and recent-article providers)
 *   Firecrawl (optional page enrichment)
 *   Wikipedia / DuckDuckGo (free fallbacks, always available)
 *
 * Request Body:
 * ┌─────────────────┬──────────┬──────────────────────────────────────────┐
 * │ query           │ string   │ REQUIRED. The search query               │
 * │ preferredModel  │ string   │ Optional. AI model ID for synthesis      │
 * │ maxResults      │ number   │ Optional. Max results (default: 8)       │
 * │ includeTrace    │ boolean  │ Optional. Return step-by-step trace      │
 * │ sourcesOnly     │ boolean  │ Optional. Rank sources, skip synthesis   │
 * └─────────────────┴──────────┴──────────────────────────────────────────┘
 *
 * Response:
 * ┌─────────────────┬──────────────────────────────────────────────────────┐
 * │ answer          │ AI-synthesized answer with [1][2] citations          │
 * │ sources         │ Array of { index, title, url, snippet, source }      │
 * │ queryType       │ news | factual | realtime | general | weather | ...  │
 * │ modelUsed       │ Which AI model synthesized the answer                │
 * │ searchTimeMs    │ Total pipeline time in milliseconds                  │
 * │ totalSources    │ Number of sources used                               │
 * │ stepTrace       │ (optional) Step-by-step pipeline trace               │
 * └─────────────────┴──────────────────────────────────────────────────────┘
 *
 * Pipeline Steps:
 *   Step 1 → Query Analysis   (type, entities, clean terms)
 *   Step 2 → Source Selection (configured providers + always-on free fallbacks)
 *   Step 3 → Parallel Fetch   (web/news providers) + optional Firecrawl enrichment
 *   Step 4 → Merge & Rank     (deduplicate, score)
 *   Step 5 → AI Synthesis     (grounded answer from results + full content)
 *   Step 6 → Citation Build   ([1][2][3] references)
 */

import type { Request, Response } from 'express';
import { runFullSearchPipeline } from '../../flows/search-pipeline';

export async function searchHandler(req: Request, res: Response): Promise<void> {
  const startTime = Date.now();

  try {
    // ── Validation ──────────────────────────────────────────────────────────
    const { query, preferredModel, maxResults, includeTrace, sourcesOnly } = req.body;

    if (!query || typeof query !== 'string') {
      res.status(400).json({
        error: 'MISSING_QUERY',
        message: 'query is required and must be a string',
        example: { query: 'latest AI news', preferredModel: 'gemini-3.6-flash' },
      });
      return;
    }

    if (query.trim().length === 0) {
      res.status(400).json({ error: 'EMPTY_QUERY', message: 'query cannot be empty' });
      return;
    }

    if (query.length > 500) {
      res.status(400).json({ error: 'QUERY_TOO_LONG', message: 'query must be under 500 characters' });
      return;
    }

    // ── Run Pipeline ────────────────────────────────────────────────────────
    const result = await runFullSearchPipeline({
      query: query.trim(),
      preferredModel: typeof preferredModel === 'string' ? preferredModel : undefined,
      maxResults: typeof maxResults === 'number' ? Math.min(maxResults, 15) : 8,
      includeStepTrace: includeTrace === true,
      /*
       * The research workflow service asks for sources only: it writes its own
       * report from verified quotes, so a second AI summary here would cost a model
       * call and produce text that cannot be cited. Everyone else gets the full
       * pipeline, unchanged.
       */
      sourcesOnly: sourcesOnly === true,
    });

    // ── Response ────────────────────────────────────────────────────────────
    res.json({
      success: true,
      ...result,
      responseTime: `${Date.now() - startTime}ms`,
      timestamp: new Date().toISOString(),
    });

  } catch (error) {
    console.error('[Search API] Error:', error);
    res.status(500).json({
      success: false,
      error: 'SEARCH_FAILED',
      message: error instanceof Error ? error.message : 'Search pipeline failed',
      responseTime: `${Date.now() - startTime}ms`,
      timestamp: new Date().toISOString(),
    });
  }
}
