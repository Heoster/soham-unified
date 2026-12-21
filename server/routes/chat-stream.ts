import { loadCrossDeviceHistory } from '../memory/agent-memory';
import { historyContent } from '../utils/followup-context';
import {
  buildClientHistoryBlock,
  sanitizeClientHistory,
  sanitizeClientMemories,
  shouldUseClientHistory,
} from '../memory/client-memory';
import { isValidSessionKey, recallSessionMemory, rememberForSession } from '../memory/session-memory';
/**
 * POST /api/chat/stream
 * ─────────────────────────────────────────────────────────────────────────────
 * SSE streaming chat endpoint.
 *
 * Event types sent to client:
 *   { type: 'status',  text: string }           — pipeline stage label
 *   { type: 'token',   text: string }           — one AI token
 *   { type: 'image',   url, provider, text }    — image generation result
 *   { type: 'play',    tool, ok, openUrl,
 *                      embedUrl, video, … }      — YouTube play result (render iframe + tab fallback)
 *   { type: 'sources', sources: [{ title, url, tool }] } — research URLs used (deduped, ≤12)
 *   { type: 'tools',   toolsUsed: string[] }    — Groq builtin tools invoked (browser_search, …)
 *   { type: 'done',    modelUsed, autoRouted, agentTools, agentPlannedBy }  — stream finished
 *   { type: 'error',   text: string }           — fatal error
 */

import type { Request, Response } from 'express';
import { streamWithSmartFallback, getFriendlyErrorMessage } from '../routing/smart-fallback';
import {
  buildSohamPromptContext,
  persistSohamMemory,
  extractLongTermMemoriesAsync,
  triggerAutoLearnAsync,
} from '../core/orchestrator';
import { getIntentDetector } from '../core/intent-detector';
import { planToolCalls, isSohamAgentDisabled } from '../core/soham-agent';
import { chartCompletionSuffix, completeAnswerWithChart } from '../core/answer-completion';
import { buildNewsDigest } from '../core/news-digest';
import { collectResearchSources, runToolByName } from '../tools/agent-tools';
import { getSOHAMPipeline } from '../image/soham-image-pipeline';
import { buildSystemPrompt } from './system-prompt';
import { resolveAutoRoute } from '../routing/auto-router';
import { logger } from '../utils/logger';
import { parseGroqToolOptions } from '../routing/groq-tool-options';
import { stripInjectedContext } from '../utils/clean-message';
import { TokenOutputSanitizer } from '../utils/sanitize-model-output';
import {
  buildPlayClarifyingAnswer,
  buildPlayFailureAnswer,
  enforcePlaybackHonesty,
} from '../core/playback-answer';
import { parseActionJson } from '../utils/action-json';

// ── SSE helpers ───────────────────────────────────────────────────────────────

function sseWrite(res: Response, data: object): void {
  if (!res.writableEnded) {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }
}

function sseEnd(res: Response): void {
  if (!res.writableEnded) {
    res.end();
  }
}

// ── Handler ───────────────────────────────────────────────────────────────────

export async function chatStreamHandler(req: Request, res: Response): Promise<void> {
  const startTime = Date.now();
  const {
    message,
    settings = {},
    /*
     * Conversation and memory now arrive as structure, not as text glued onto
     * the message.
     *
     * The old trailer (`USER_MEMORY\npref: …`) was stripped before the prompt
     * on purpose — unverifiable text pretending to be context — which meant a
     * browser's memory reached the model never. Both fields below are bounded,
     * sanitised and composed server-side (see `memory/client-memory.ts`), and
     * neither is ever stored.
     */
    history: rawClientHistory,
    memory: rawClientMemory,
  } = req.body;
  const userId = req.verifiedUserId;

  /*
   * The session scratchpad: a client-held secret naming a short-lived, in-process
   * set of facts. It is the fallback for the case where a browser cannot send
   * its memory (a second tab, a reload mid-turn, storage blocked) and the
   * reason a conversation does not go blank halfway through.
   */
  const rawSessionKey = req.headers['x-session-key'];
  const sessionKey = Array.isArray(rawSessionKey) ? rawSessionKey[0] : rawSessionKey;
  const hasSessionKey = isValidSessionKey(sessionKey);

  // ── Validation ──────────────────────────────────────────────────────────────
  if (!message || typeof message !== 'string' || !message.trim()) {
    res.status(400).json({ error: 'MISSING_MESSAGE', message: 'message field is required' });
    return;
  }
  if (message.length > 10000) {
    res.status(400).json({ error: 'MESSAGE_TOO_LONG', message: 'Message exceeds 10,000 characters' });
    return;
  }
  let groqToolOptions;
  try { groqToolOptions = parseGroqToolOptions(settings); }
  catch (error) {
    res.status(400).json({ error: 'INVALID_GROQ_TOOL_OPTIONS', message: error instanceof Error ? error.message : 'Invalid Groq tool options' });
    return;
  }

  // ── SSE headers ─────────────────────────────────────────────────────────────
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store, no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // disable Nginx/Render proxy buffering
  res.flushHeaders();

  // ── Abort on client disconnect ───────────────────────────────────────────────
  // Use res.on('close') — fires when the actual TCP connection drops.
  // req.on('close') fires when the request body is consumed (immediately for POST).
  let clientGone = false;
  res.on('close', () => { clientGone = true; });

  // ── Hard SSE timeout — 5 minutes max ────────────────────────────────────────
  const SSE_TIMEOUT_MS = 5 * 60_000;
  const sseTimeout = setTimeout(() => {
    if (!res.writableEnded) {
      sseWrite(res, { type: 'error', text: 'Response timeout. Please try again.' });
      sseEnd(res);
    }
  }, SSE_TIMEOUT_MS);

  // ── Single heartbeat — keeps proxies alive, cleared in finally ───────────────
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(': heartbeat\n\n');
  }, 2000);

  try {
    /*
     * Two sources, one conversation.
     *
     * Verified users get their history from server storage — that is the
     * authoritative record and it is what makes cross-device sync work. When
     * there is no verified owner (anonymous, or an unverifiable sign-in) the
     * browser's copy is used instead: it is the *only* copy that exists, and
     * refusing to read it is what made the assistant forget a name stated two
     * messages earlier.
     */
    const serverHistory = await loadCrossDeviceHistory(userId, 12);

    /*
     * The single gate for "may this browser's conversation be used?".
     *
     * Everything downstream — model history, the prompt's conversation block,
     * intent detection — reads the result of this one decision, so there is no
     * second place for the rule to drift.
     */
    const clientTurns = shouldUseClientHistory(
      userId,
      serverHistory.length,
      Boolean(req.identityDegraded),
    )
      ? sanitizeClientHistory(rawClientHistory)
      : [];

    const convertedHistory = serverHistory.length > 0
      ? serverHistory.map((msg: any) => ({
          role: msg.role === 'assistant' ? 'model' as const : 'user' as const,
          content: historyContent(msg),
        }))
      : clientTurns.map(turn => ({
          role: turn.role === 'assistant' ? 'model' as const : 'user' as const,
          content: turn.content,
        }));

    /*
     * Memory the request brought, or — if it brought none — what this session
     * has already been told. Ranked against the current message, capped, and
     * framed by the server before it is allowed near the prompt.
     */
    const deviceMemory = sanitizeClientMemories(rawClientMemory).memories;
    const clientMemory = deviceMemory.length > 0
      ? deviceMemory
      : hasSessionKey
        ? recallSessionMemory(sessionKey)
        : [];
    const clientHistoryBlock = buildClientHistoryBlock(clientTurns);
    // Frontend appends a SOHAM_CLOCK block to `message`; strip it for intent
    // routing and memory. The model prompt keeps it (it needs the time).
    const userMessage = stripInjectedContext(message);

    // ── Intent detection (regex — deterministic fallback) ────────────────────
    const intentDetector = getIntentDetector();
    const intent = intentDetector.detect(userMessage, convertedHistory);

    // ── Model-driven plan (SOHAM agent): the model decides which tools this
    // request needs — playback, search+page reading, wikipedia, charts, image
    // gen, memory extraction… Falls back to regex routing on any failure.
    const agentDisabled = isSohamAgentDisabled();
    const agentPlan = agentDisabled ? null : await planToolCalls(userMessage, convertedHistory).catch(() => null);
    const planImage = agentPlan?.tools.find(t => t.tool === 'image_generate');
    const planChart = agentPlan?.tools.find(t => t.tool === 'chart');
    // Short-circuits are for single-purpose plans only (or no plan + regex).
    // A chart/image inside a MIXED plan runs inline via the agent — the SVG or
    // generated image rides the `image` SSE event after context settles — so
    // the other tools in the plan are not silently dropped.
    const planImageOnly = Boolean(agentPlan && agentPlan.tools.length > 0 && agentPlan.tools.every(t => t.tool === 'image_generate'));
    const planChartOnly = Boolean(agentPlan && agentPlan.tools.length > 0 && agentPlan.tools.every(t => t.tool === 'chart'));
    const imageFromRegex = !agentPlan && intent.intent === 'IMAGE_GENERATION' && intent.confidence > 0.6;
    const chartFromRegex = !agentPlan && intent.intent === 'CHART_GENERATION' && intent.confidence > 0.6;
    const imageWanted = planImageOnly || imageFromRegex;
    const chartWanted = !imageWanted && (planChartOnly || chartFromRegex);
    const imagePrompt = planImage?.query || intent.extractedQuery || userMessage;
    const chartPrompt = planChart?.query || intent.extractedQuery || userMessage;

    // ── Image generation ─────────────────────────────────────────────────────
    if (imageWanted) {
      sseWrite(res, { type: 'status', text: 'Generating image…' });
      try {
        const pipeline = getSOHAMPipeline();
        const imageResult = await pipeline.generate({
          userPrompt: imagePrompt,
          userId: userId || 'anonymous',
        });

        sseWrite(res, { type: 'image', url: imageResult.url, provider: imageResult.provider, text: "✨ Here's your image!" });
        sseWrite(res, { type: 'done', modelUsed: `image/${imageResult.model}`, autoRouted: false, responseTime: `${Date.now() - startTime}ms` });

        persistSohamMemory({ userId, userMessage, assistantMessage: `[Image generated: ${imageResult.enhancedPrompt}]` }).catch(() => {});
        sseEnd(res);
        return;
      } catch (imageError) {
        logger.warn('[Stream] Image generation failed, falling back to text', {
          error: imageError instanceof Error ? imageError.message : String(imageError),
        });
        // fall through to text generation
      }
    }

    // ── Chart generation (deterministic SVG — never the diffusion pipeline) ──
    if (chartWanted) {
      sseWrite(res, { type: 'status', text: 'Drawing chart…' });
      try {
        const { runChartPipeline } = await import('../flows/chart');
        const chart = await runChartPipeline({
          query: chartPrompt,
          preferredModel: typeof settings.model === 'string' && settings.model !== 'auto' ? settings.model : undefined,
        });

        const noteSuffix = chart.note ? `\n\n_${chart.note}_` : '';
        const content = `**${chart.title}**\n\n${chart.tableMarkdown}${noteSuffix}`;

        // Stream the table as one token chunk so the markdown renders, then the
        // SVG as an image event — same rendering path as image generation.
        sseWrite(res, { type: 'token', text: content });
        sseWrite(res, { type: 'image', url: chart.imageDataUri, provider: 'soham-chart', text: chart.title });
        sseWrite(res, { type: 'done', modelUsed: chart.modelUsed ? `chart/${chart.modelUsed}` : 'chart/soham-svg', autoRouted: false, responseTime: `${Date.now() - startTime}ms` });

        persistSohamMemory({ userId, userMessage, assistantMessage: `[Chart generated: ${chart.title}]\n\n${chart.tableMarkdown}` }).catch(() => {});
        sseEnd(res);
        return;
      } catch (chartError) {
        logger.warn('[Stream] Chart pipeline failed, falling back to text', {
          error: chartError instanceof Error ? chartError.message : String(chartError),
        });
        // fall through to text generation
      }
    }

    // ── Build context ────────────────────────────────────────────────────────
    sseWrite(res, { type: 'status', text: 'Thinking…' });

    let agentContext: Awaited<ReturnType<typeof buildSohamPromptContext>>;
    let systemPrompt: string;
    try {
      [systemPrompt, agentContext] = await Promise.all([
        Promise.resolve(buildSystemPrompt(settings.tone || 'helpful', settings.technicalLevel || 'intermediate')),
        buildSohamPromptContext({ message, history: convertedHistory, userId, agentPlan, clientMemory, clientHistoryBlock }),
      ]);
    } finally {
      clearInterval(heartbeat);
    }


    if (clientGone) { sseEnd(res); return; }

    if (agentContext.toolsUsed.length > 0) {
      const toolNames = agentContext.toolsUsed.map((t: any) => t.tool).join(', ');
      sseWrite(res, { type: 'status', text: `Using: ${toolNames}…` });
    }

    // Emit a dedicated play event so the chat page can mount the iframe (and its
    // "open in tab" fallback) without waiting for the full model response.
    const playTool = agentContext.toolsUsed.find((t: any) => t?.tool === 'play_video');
    if (playTool) {
      sseWrite(res, {
        type: 'play',
        tool: 'play_video',
        ok: !!playTool.ok,
        openUrl: playTool.openUrl,   // watch URL (or search URL when ok=false)
        embedUrl: playTool.embedUrl, // undefined when ok=false
        video: playTool.video,       // { videoId, title, channel, thumbnailUrl }
        ...(playTool.sources ? { candidates: playTool.sources.slice(1) } : {}),
      });
    }

    /*
     * A failed play never reaches a model.
     *
     * The instruction in the tool result ("say plainly that playback did not
     * start, never write 'Playing …', never invent a title") was already as
     * firm as prose gets, and an exported conversation shows two different
     * models ignoring it in a row — inventing a song, claiming it was playing,
     * and shipping a literal `YOUR_VIDEO_ID` link after an upstream 504. The
     * honest answer needs no model: it is a template built from the query and
     * the search URL, and the third turn of that same conversation shows it
     * reads well. So build it here and skip generation entirely.
     *
     * Only when the play was the whole plan: a mixed plan (play + image, play
     * + search) still needs its prose, and that case is audited after the
     * stream instead.
     */
    if (playTool && !playTool.ok && agentContext.toolsUsed.length === 1) {
      const answer = playTool.needsTitle
        ? buildPlayClarifyingAnswer({ query: playTool.query })
        : buildPlayFailureAnswer({ query: playTool.query, searchUrl: playTool.openUrl });

      const shortCircuitLayers = req.identityDegraded
        ? [...agentContext.degradedLayers, 'identity']
        : agentContext.degradedLayers;

      sseWrite(res, { type: 'token', text: answer });
      sseWrite(res, {
        type: 'done',
        modelUsed: 'soham/play-video',
        autoRouted: false,
        agentTools: agentContext.agentTools,
        responseTime: `${Date.now() - startTime}ms`,
        ...(shortCircuitLayers.length > 0 && { degradedLayers: shortCircuitLayers }),
        ...(req.identityDegraded && { identityIssue: req.identityDegraded }),
        ...(req.identityCode && { identityCode: req.identityCode }),
      });
      sseEnd(res);

      persistSohamMemory({ userId, userMessage, assistantMessage: answer })
        .catch(err => logger.warn('[Stream] Memory persist failed', { error: err instanceof Error ? err.message : String(err) }));
      logger.info('[Stream] Playback failed — answered deterministically', {
        needsTitle: Boolean(playTool.needsTitle),
      });
      return;
    }

    // A mixed plan (chart + other tools) lands here instead of the chart
    // short-circuit — emit the SVG through the same image event.
    const chartResult = agentContext.toolsUsed.find((t: any) => t?.chart);
    if (chartResult?.chart) {
      sseWrite(res, { type: 'image', url: chartResult.chart.imageDataUri, provider: 'soham-chart', text: chartResult.chart.title });
    }

    // Same for a mixed plan carrying image_generate: render now, emit the image
    // event, and let the text reply be synthesized alongside it.
    const imageAsk = agentContext.toolsUsed.find((t: any) => t?.tool === 'image_generate' && t.ok);
    if (imageAsk) {
      try {
        const pipeline = getSOHAMPipeline();
        const imageResult = await pipeline.generate({
          userPrompt: imageAsk.query || userMessage,
          userId: userId || 'anonymous',
        });
        sseWrite(res, { type: 'image', url: imageResult.url, provider: imageResult.provider, text: "✨ Here's your image!" });
      } catch (imageError) {
        logger.warn('[Stream] Mixed-plan image generation failed', {
          error: imageError instanceof Error ? imageError.message : String(imageError),
        });
      }
    }

    // Structured research sources → citations UI. Emitted once, after context
    // settles and before tokens, so the client can render the citation list
    // while the answer streams in. Deduped by URL, tool-tagged, capped at 12.
    const researchSources = collectResearchSources(agentContext.toolsUsed);
    if (researchSources.length > 0) {
      sseWrite(res, { type: 'sources', sources: researchSources });
    }

    /*
     * Headline cards. Sent as its own event — not folded into `sources` — so the
     * UI can render a news panel (publisher, relative time, link) without
     * guessing which of the citations are articles, and so a message whose news
     * came from a tool without `articles` still has clean citations.
     */
    const newsDigest = buildNewsDigest(agentContext.toolsUsed);
    if (newsDigest) {
      sseWrite(res, { type: 'news', news: newsDigest });
    }

    // ── Routing ──────────────────────────────────────────────────────────────
    // Auto mode: pick the best model per intent.
    // Manual mode: honour the user's explicit model choice.
    const isAutoMode = !settings.model || settings.model === 'auto';
    let preferredModelId: string | undefined;
    let modelChain: string[] | undefined;
    let routingCategory: any;
    let generationParams = { temperature: 0.7, topP: 0.9, topK: 40, maxOutputTokens: 4096 };

    if (isAutoMode) {
      const autoRoute = resolveAutoRoute(intent.intent);
      preferredModelId = autoRoute.preferredModelId || undefined;
      modelChain = autoRoute.modelChain;
      routingCategory = autoRoute.category;
      generationParams = autoRoute.params;
    } else {
      preferredModelId = settings.model;
      routingCategory = 'general';
    }

    // ── Stream tokens ────────────────────────────────────────────────────────
    sseWrite(res, { type: 'status', text: 'Generating response…' });

    let modelUsed = 'unknown';
    let autoRouted = false;
    /*
     * Why this model answered — `requested` (the one asked for), `auto` (the
     * router chose) or `fallback` (an earlier model errored). Previously only
     * `fallbackTriggered` survived, and it was shipped as `autoRouted`, so the
     * badge appeared exactly when things had gone wrong and stayed silent when
     * the router switched models. Both facts are kept now, and the field the UI
     * reads means what its name says.
     */
    let routeReason: 'requested' | 'auto' | 'fallback' = isAutoMode ? 'auto' : 'requested';
    let failedAttempts = 0;
    let fullText = '';
    let rawFullText = '';
    // Free-router models sometimes leak tool-call/reasoning markup as tokens.
    // Filter it live — the client renders tokens as they arrive and cannot retract.
    const outputSanitizer = new TokenOutputSanitizer();

    const tokenStream = streamWithSmartFallback(
      {
        prompt: agentContext.prompt,
        systemPrompt,
        history: convertedHistory,
        preferredModelId,
        modelChain,
        category: routingCategory,
        params: generationParams,
        ...groqToolOptions,
      },
      (selectedModel) => { modelUsed = selectedModel; }
    );

    // Manually drain the generator so we capture the return value (metadata)
    let streamResult = await tokenStream.next();
    while (!streamResult.done) {
      if (clientGone) break;
      const token = streamResult.value as string;
      rawFullText += token;
      const clean = outputSanitizer.push(token);
      if (clean) {
        fullText += clean;
        sseWrite(res, { type: 'token', text: clean });
      }
      streamResult = await tokenStream.next();
    }
    const tail = outputSanitizer.flush();
    if (tail) {
      fullText += tail;
      sseWrite(res, { type: 'token', text: tail });
    }
    fullText = fullText.trim();

    // ── Rescue: the model printed a raw action descriptor instead of replying
    // (e.g. {"action":"web_search","query":"…"} — seen from openrouter-free-router).
    // The backend executes SOHAM tools itself before generation, so this is never
    // a valid answer: run the requested tool for real, then re-answer with its
    // result instead of showing the user JSON.
    const actionReq = parseActionJson(rawFullText);
    let rescued = false;
    if (actionReq && !clientGone) {
      rescued = true;
      sseWrite(res, { type: 'status', text: 'Running the requested lookup…' });
      try {
        const toolResult = await runToolByName(actionReq.tool, actionReq.query, convertedHistory);
        const rescueSources = collectResearchSources([toolResult]);
        if (rescueSources.length) sseWrite(res, { type: 'sources', sources: rescueSources });

        const rescuePrompt = `${agentContext.prompt}\n\nSOHAM tool result (${actionReq.tool} → ${actionReq.query}):\n${toolResult.output}\n\nUsing the tool result above, answer the user's original question directly and conversationally. Do not output JSON, "action" objects, or any tool-call syntax — write only the final answer.`;
        fullText = '';
        const rescueSanitizer = new TokenOutputSanitizer();
        const rescueStream = streamWithSmartFallback(
          {
            prompt: rescuePrompt,
            systemPrompt,
            history: convertedHistory,
            preferredModelId,
            modelChain,
            category: routingCategory,
            params: generationParams,
            ...groqToolOptions,
          },
          (selectedModel) => { modelUsed = selectedModel; }
        );
        let rescueResult = await rescueStream.next();
        while (!rescueResult.done) {
          if (clientGone) break;
          const raw = rescueResult.value as string;
          const clean = rescueSanitizer.push(raw);
          if (clean) {
            fullText += clean;
            sseWrite(res, { type: 'token', text: clean });
          }
          rescueResult = await rescueStream.next();
        }
        const rescueTail = rescueSanitizer.flush();
        if (rescueTail) {
          fullText += rescueTail;
          sseWrite(res, { type: 'token', text: rescueTail });
        }
        fullText = fullText.trim();
        // If the model STILL produces nothing but markup/JSON, give the tool's
        // grounded output verbatim rather than an empty bubble or raw JSON.
        if (!fullText || parseActionJson(fullText)) {
          fullText = `Here's what I found:\n\n${toolResult.output}`;
          sseWrite(res, { type: 'token', text: fullText });
        }
      } catch (rescueError) {
        logger.warn('[Stream] Action-JSON rescue failed', { error: rescueError instanceof Error ? rescueError.message : String(rescueError) });
        if (!fullText) {
          fullText = 'I had trouble generating a response — please try again.';
          sseWrite(res, { type: 'token', text: fullText });
        }
      }
    } else if (!fullText && !clientGone) {
      // If the model produced nothing but markup, the client is staring at an empty
      // bubble — say something rather than nothing.
      fullText = 'I had trouble generating a response — please try again.';
      sseWrite(res, { type: 'token', text: fullText });
    }

    // Capture final metadata from generator return value — skipped when the
    // rescue path ran, which re-selects the model itself via its own callback.
    if (!rescued && streamResult.done && streamResult.value) {
      const meta = streamResult.value as {
        modelUsed: string;
        fallbackTriggered: boolean;
        routeReason?: 'requested' | 'auto' | 'fallback';
        failedAttempts?: number;
        toolsUsed?: string[];
      };
      modelUsed = meta.modelUsed ?? modelUsed;
      routeReason = meta.routeReason ?? (meta.fallbackTriggered ? 'fallback' : routeReason);
      failedAttempts = meta.failedAttempts ?? 0;
      if (meta.toolsUsed?.length) {
        sseWrite(res, { type: 'tools', toolsUsed: meta.toolsUsed });
      }
    }

    /*
     * The badge says "auto-routed" only when the router actually chose the
     * model; a fallback gets its own wording instead of borrowing this one.
     * Derived once, after the stream, so the rescue path is covered too.
     */
    autoRouted = routeReason === 'auto';

    /*
     * Deterministic completion for a mixed plan: a drawn chart must bring its
     * numbers with it. The synthesis model sees the SVG only as an event, so a
     * reply that names the chart but never shows the table is the documented
     * failure mode — append it from the tool result instead of trusting prose.
     */
    const completed = completeAnswerWithChart(fullText, agentContext.toolsUsed);
    if (completed.appended) {
      const suffix = chartCompletionSuffix(fullText, completed.text);
      fullText = completed.text;
      if (!clientGone && suffix) sseWrite(res, { type: 'token', text: suffix });
      logger.info('[Stream] Appended the chart table the answer omitted');
    }

    /*
     * Audit the answer against what actually happened to the play.
     *
     * A single-tool failure was answered deterministically above and never got
     * here. This is the mixed-plan case (play + image, play + search), where the
     * model's prose is still needed — and where it has already been streamed to
     * the browser, so it cannot be taken back. Logging it is the honest option,
     * and it is the only way to learn that a model keeps slipping.
     */
    if (playTool) {
      const verdict = enforcePlaybackHonesty({
        text: fullText,
        ok: Boolean(playTool.ok),
        videoId: playTool.video?.videoId,
        query: playTool.query ?? userMessage,
        searchUrl: playTool.openUrl,
        needsTitle: Boolean(playTool.needsTitle),
      });
      if (verdict.rewritten) {
        logger.warn('[Stream] Answer misreported playback in a mixed plan', {
          reasons: verdict.reasons,
          toolCount: agentContext.toolsUsed.length,
        });
      }
    }

    if (clientGone) { sseEnd(res); return; }

    /*
     * An unverified sign-in means the account's stored memory and history were
     * not readable — `verifiedUserId` is empty, so every owner-scoped read was
     * skipped. What this turn *did* use is the device's own memory and, since
     * the gate was fixed, the conversation the browser sent with it. The event
     * carries the reason ('invalid' vs 'unavailable') so a transcript can be
     * diagnosed without the server's logs, and the client can force a token
     * refresh and answer the next turn properly.
     */
    const degradedLayers = req.identityDegraded
      ? [...agentContext.degradedLayers, 'identity']
      : agentContext.degradedLayers;

    sseWrite(res, {
      type: 'done',
      modelUsed,
      autoRouted,
      routeReason,
      agentTools: agentContext.agentTools,        // [] when the planner chose no tools / regex fallback
      agentPlannedBy: agentContext.agentPlannedBy, // 'model' | 'fallback'
      responseTime: `${Date.now() - startTime}ms`,
      ...(degradedLayers.length > 0 && { degradedLayers }),
      ...(req.identityDegraded && { identityIssue: req.identityDegraded }),
      ...(req.identityCode && { identityCode: req.identityCode }),
      ...(failedAttempts > 0 && { failedAttempts }),
    });
    sseEnd(res);

    // ── Non-blocking post-processing ─────────────────────────────────────────
    if (fullText) {
      persistSohamMemory({ userId, userMessage, assistantMessage: fullText })
        .catch(err => logger.warn('[Stream] Memory persist failed', { error: err instanceof Error ? err.message : String(err) }));
      if (agentContext.agentMemoryExtract !== false) extractLongTermMemoriesAsync(userId, userMessage, fullText);
      /*
       * Keep this session's scratchpad warm even when the browser never calls
       * `/device/memory/turn` (anonymous users on the fast path). Nothing is
       * stored: the entry expires with the session, and only a holder of the
       * session key can name it.
       */
      if (hasSessionKey && clientMemory.length > 0) rememberForSession(sessionKey, clientMemory);
      triggerAutoLearnAsync({ userMessage, assistantMessage: fullText, toolResults: agentContext.toolsUsed, modelUsed });
    }

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    const diagnostic = error && typeof error === 'object' && 'diagnostic' in error
      ? String((error as { diagnostic: unknown }).diagnostic)
      : errorMessage;
    logger.error('[Stream] Fatal error', { error: diagnostic, userId });
    /*
     * The sentence is for the person; the code is for whoever reads the
     * transcript later. A bare "SOHAM could not complete that request" in an
     * export cannot be told apart from a rate limit, an empty completion or a
     * provider outage — which is exactly how this turn failed in the wild.
     */
    const errorCode = error && typeof error === 'object' && 'code' in error
      ? String((error as { code: unknown }).code)
      : 'STREAM_FAILED';
    sseWrite(res, { type: 'error', text: getFriendlyErrorMessage(error), code: errorCode });
    sseEnd(res);
  } finally {
    clearTimeout(sseTimeout);
    clearInterval(heartbeat);
  }
}
