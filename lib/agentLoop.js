const providers = require('../providers');
const tools = require('./tools');
const ragStore = require('./ragStorePg');
const evalLib = require('./eval');
const semanticCache = require('./semanticCache');
const reranker = require('./reranker');
const { createApproval } = require('./pendingApprovals');

const DEFAULT_MAX_ROUNDS = 6;
const HARD_MAX_ROUNDS = 25;

let approvalCounter = 1;

function createAbortError(message = 'Turn cancelled') {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw createAbortError();
}

/**
 * Runs one full agent turn (possibly several LLM<->tool rounds), emitting a
 * stream of step events via onEvent for the frontend to visualize live.
 */
async function runTurn(opts, onEvent) {
  const {
    userInput,
    history = [],
    chatProvider,
    chatModel,
    chatConfig,
    systemPrompt,
    temperature,
    maxTokens,
    autoApprove = false,
    useRag = false,
    ragTopK = 3,
    useReranker = false,
    maxRounds = DEFAULT_MAX_ROUNDS,
    embedProvider,
    embedModel,
    embedConfig,
    enabledTools, // undefined/null => all tools; [] => zero tools
    runEval = true,
    judgeProvider,
    judgeModel,
    judgeConfig,
    referenceAnswer,
    useSemanticCache = false,
    semanticCacheThreshold,
    signal,
  } = opts;

  const startedAt = Date.now();
  const timings = { ragMs: 0, rerankMs: 0, cacheMs: 0, llmMs: 0, toolsMs: 0, evalMs: 0, totalMs: 0 };
  onEvent({ type: 'user_input', content: userInput });

  throwIfAborted(signal);

  const safeTopK = Math.max(1, Math.min(20, parseInt(ragTopK, 10) || 3));
  const messages = [...history, { role: 'user', content: userInput }];
  let retrievalResults = { semantic: [], lexical: [], fused: [] };
  let ragSystemMessage = null;

  if (useRag) {
    onEvent({ type: 'rag_start', query: userInput });
    const ragStarted = Date.now();
    const retrieveTopK = useReranker ? Math.min(safeTopK * 3, 15) : safeTopK;
    retrievalResults = await ragStore.retrieve(
      { query: userInput, topK: retrieveTopK, embedProvider, embedModel, embedConfig, signal },
      (evt) => {
        if (evt.type === 'rag_retrieval') {
          onEvent({ ...evt, durationMs: Date.now() - ragStarted });
        } else {
          onEvent(evt);
        }
      }
    );
    timings.ragMs = Date.now() - ragStarted;

    throwIfAborted(signal);

    let contextDocs = retrievalResults.fused;
    if (useReranker && retrievalResults.fused.length) {
      onEvent({ type: 'rerank_start', candidateCount: retrievalResults.fused.length });
      const rerankStarted = Date.now();
      const reranked = await reranker.rerank({
        query: userInput,
        candidates: retrievalResults.fused,
        chatProvider,
        chatModel,
        chatConfig,
        topK: safeTopK,
        signal,
      });
      timings.rerankMs = Date.now() - rerankStarted;
      retrievalResults = { ...retrievalResults, reranked };
      contextDocs = reranked;
      onEvent({ type: 'rerank_result', reranked, durationMs: timings.rerankMs });
    } else if (useReranker) {
      retrievalResults = { ...retrievalResults, reranked: [] };
    }

    if (contextDocs.length) {
      const contextBlock = contextDocs
        .map((r, i) => `[${i + 1}] (score ${r.score.toFixed(3)}) ${r.text}`)
        .join('\n\n');
      ragSystemMessage = {
        role: 'system',
        content: `Use the following retrieved context to answer the user if relevant. Cite it naturally; do not invent facts beyond it and your own general knowledge.\n\n${contextBlock}`,
      };
    }
  }

  const customSystemMessage =
    typeof systemPrompt === 'string' && systemPrompt.trim()
      ? { role: 'system', content: systemPrompt.trim() }
      : null;

  // Ephemeral per-turn system instructions (never persisted in session history).
  const buildApiMessages = () => {
    const prefix = [];
    if (customSystemMessage) prefix.push(customSystemMessage);
    if (ragSystemMessage) prefix.push(ragSystemMessage);
    return prefix.length ? [...prefix, ...messages] : messages;
  };

  // Strict enabledTools semantics: explicit [] disables all tools.
  const allTools = Array.isArray(enabledTools)
    ? tools.listTools().filter((t) => enabledTools.includes(t.name))
    : tools.listTools();

  const effectiveMaxRounds = Math.min(HARD_MAX_ROUNDS, Math.max(1, parseInt(maxRounds, 10) || DEFAULT_MAX_ROUNDS));
  const usageTotals = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let savedUsage = null;
  let round = 0;
  let finalContent = '';
  let cacheHit = false;
  let endedWithPendingTools = false;

  const cacheContextKey = [customSystemMessage?.content || '', ragSystemMessage?.content || '']
    .filter(Boolean)
    .join('\n---\n') || null;

  throwIfAborted(signal);

  if (useSemanticCache) {
    onEvent({ type: 'cache_check_start' });
    const cacheStarted = Date.now();
    try {
      const hit = await semanticCache.lookup({
        chatProvider,
        chatModel,
        enabledTools: allTools.map((t) => t.name),
        ragContextText: cacheContextKey,
        userInput,
        embedProvider,
        embedModel,
        embedConfig,
        threshold: semanticCacheThreshold,
        signal,
      });
      timings.cacheMs = Date.now() - cacheStarted;
      if (hit) {
        cacheHit = true;
        round = 1;
        finalContent = hit.content;
        savedUsage = hit.usage || null;
        messages.push({ role: 'assistant', content: hit.content });
        onEvent({
          type: 'cache_hit',
          score: hit.score,
          matchedQuery: hit.matchedQuery || null,
          savedUsage,
          durationMs: timings.cacheMs,
        });
        onEvent({
          type: 'llm_response',
          round,
          content: hit.content,
          toolCalls: [],
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          savedUsage,
          cached: true,
          durationMs: 0,
        });
      } else {
        onEvent({ type: 'cache_miss', durationMs: timings.cacheMs });
      }
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw createAbortError();
      timings.cacheMs = Date.now() - cacheStarted;
      onEvent({ type: 'cache_warning', message: `Semantic cache skipped: ${err.message}`, durationMs: timings.cacheMs });
    }
  }

  while (!cacheHit && round < effectiveMaxRounds) {
    throwIfAborted(signal);
    round += 1;
    const apiMessages = buildApiMessages();
    onEvent({
      type: 'llm_prompt',
      round,
      provider: chatProvider,
      model: chatModel,
      messages: sanitize(apiMessages),
      tools: allTools,
    });

    const llmStarted = Date.now();
    let response;
    try {
      response = await providers.chat(chatProvider, {
        model: chatModel,
        messages: apiMessages,
        tools: allTools,
        config: chatConfig,
        temperature,
        maxTokens,
        signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) throw createAbortError();
      timings.llmMs += Date.now() - llmStarted;
      onEvent({ type: 'error', round, message: err.message });
      throw err;
    }
    const llmDurationMs = Date.now() - llmStarted;
    timings.llmMs += llmDurationMs;

    for (const k of Object.keys(usageTotals)) {
      if (typeof response.usage?.[k] === 'number') usageTotals[k] += response.usage[k];
    }

    onEvent({
      type: 'llm_response',
      round,
      content: response.content,
      reasoning: response.reasoning || undefined,
      toolCalls: response.toolCalls,
      usage: response.usage,
      durationMs: llmDurationMs,
    });

    if (!response.toolCalls || !response.toolCalls.length) {
      endedWithPendingTools = false;
      finalContent = response.content;
      messages.push({ role: 'assistant', content: response.content });

      if (useSemanticCache && round === 1) {
        try {
          await semanticCache.store({
            chatProvider,
            chatModel,
            enabledTools: allTools.map((t) => t.name),
            ragContextText: cacheContextKey,
            userInput,
            embedProvider,
            embedModel,
            embedConfig,
            content: response.content,
            usage: response.usage,
            signal,
          });
          onEvent({ type: 'cache_stored' });
        } catch (err) {
          if (err?.name !== 'AbortError') {
            onEvent({ type: 'cache_warning', message: `Cache store skipped: ${err.message}` });
          }
        }
      }
      break;
    }

    endedWithPendingTools = true;
    messages.push({ role: 'assistant', content: response.content, toolCalls: response.toolCalls });

    for (const call of response.toolCalls) {
      throwIfAborted(signal);
      const approvalId = `appr-${approvalCounter++}`;
      let decision = { approved: true };

      if (!autoApprove) {
        onEvent({ type: 'tool_call_pending', round, approvalId, name: call.name, args: call.args });
        decision = await createApproval(approvalId, { signal });
        if (decision.cancelled || signal?.aborted) {
          onEvent({ type: 'tool_call_decided', round, approvalId, approved: false, cancelled: true });
          throw createAbortError();
        }
        onEvent({ type: 'tool_call_decided', round, approvalId, approved: decision.approved });
      } else {
        onEvent({ type: 'tool_call_auto_approved', round, approvalId, name: call.name, args: call.args });
      }

      if (!decision.approved) {
        messages.push({ role: 'tool', toolCallId: call.id, content: 'Tool call rejected by user.' });
        onEvent({ type: 'tool_result', round, approvalId, name: call.name, rejected: true, durationMs: 0 });
        continue;
      }

      onEvent({ type: 'tool_executing', round, approvalId, name: call.name, args: call.args });
      const toolStarted = Date.now();
      try {
        const result = await tools.executeTool(call.name, call.args);
        const toolDurationMs = Date.now() - toolStarted;
        timings.toolsMs += toolDurationMs;
        const serialized = result === undefined ? 'null' : JSON.stringify(result);
        messages.push({ role: 'tool', toolCallId: call.id, content: serialized });
        onEvent({ type: 'tool_result', round, approvalId, name: call.name, result: result === undefined ? null : result, durationMs: toolDurationMs });
      } catch (err) {
        const toolDurationMs = Date.now() - toolStarted;
        timings.toolsMs += toolDurationMs;
        messages.push({ role: 'tool', toolCallId: call.id, content: `Error: ${err.message}` });
        onEvent({ type: 'tool_result', round, approvalId, name: call.name, error: err.message, durationMs: toolDurationMs });
      }
    }
  }

  if (!cacheHit && endedWithPendingTools && round >= effectiveMaxRounds) {
    onEvent({ type: 'max_rounds_reached', maxRounds: effectiveMaxRounds });
  }

  const effectiveContext = retrievalResults.reranked || retrievalResults.fused;
  const endedAt = Date.now();
  let evaluation = null;

  if (runEval) {
    throwIfAborted(signal);
    onEvent({ type: 'eval_start' });
    const evalStarted = Date.now();

    const effectiveJudgeProvider = judgeProvider || process.env.EVAL_JUDGE_PROVIDER || null;
    const effectiveJudgeModel = judgeModel || process.env.EVAL_JUDGE_MODEL || null;
    const effectiveJudgeConfig = judgeConfig || (effectiveJudgeProvider === chatProvider ? chatConfig : undefined);

    evaluation = {
      heuristics: evalLib.heuristics({
        startedAt,
        endedAt,
        rounds: round,
        usageTotals,
        savedUsage,
        timings: { ...timings, totalMs: endedAt - startedAt },
        retrievalResults: effectiveContext,
      }),
    };

    const tasks = [];
    if (effectiveJudgeProvider && effectiveJudgeModel && finalContent.trim()) {
      tasks.push(
        evalLib
          .llmJudge({
            judgeProvider: effectiveJudgeProvider,
            judgeModel: effectiveJudgeModel,
            judgeConfig: effectiveJudgeConfig,
            userInput,
            finalResponse: finalContent,
            retrievedContext: effectiveContext,
            signal,
          })
          .then((res) => { evaluation.judge = res; })
          .catch((err) => {
            if (err?.name !== 'AbortError') evaluation.judgeError = err.message;
          })
      );
    }

    if (useRag && effectiveJudgeProvider && effectiveJudgeModel) {
      if (!effectiveContext.length) {
        evaluation.ragas = { skipped: true, reason: 'No retrieved context to evaluate.' };
      } else if (!finalContent.trim()) {
        evaluation.ragas = { skipped: true, reason: 'No final answer produced.' };
      } else {
        tasks.push(
          evalLib
            .ragasEval({
              judgeProvider: effectiveJudgeProvider,
              judgeModel: effectiveJudgeModel,
              judgeConfig: effectiveJudgeConfig,
              embedProvider,
              embedModel,
              embedConfig,
              userInput,
              finalResponse: finalContent,
              retrievedContext: effectiveContext,
              referenceAnswer,
            })
            .then((res) => { evaluation.ragas = res; })
            .catch((err) => { evaluation.ragasError = err.message; })
        );
      }
    }

    await Promise.all(tasks);
    timings.evalMs = Date.now() - evalStarted;
    timings.totalMs = Date.now() - startedAt;
    evaluation.heuristics.timings = { ...timings };
    onEvent({ type: 'eval_result', evaluation, durationMs: timings.evalMs });
  } else {
    timings.totalMs = Date.now() - startedAt;
  }

  onEvent({
    type: 'turn_complete',
    finalContent,
    rounds: round,
    usage: usageTotals,
    savedUsage,
    cached: cacheHit,
    timings,
    evaluation,
    maxRoundsReached: !cacheHit && endedWithPendingTools && round >= effectiveMaxRounds,
  });

  return { messages, finalContent, evaluation };
}

function sanitize(messages) {
  return messages.map((m) => ({
    role: m.role,
    content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? null),
    toolCalls: m.toolCalls,
    toolCallId: m.toolCallId,
  }));
}

module.exports = { runTurn };
