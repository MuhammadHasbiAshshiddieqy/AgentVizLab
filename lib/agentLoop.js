const providers = require('../providers');
const tools = require('./tools');
const ragStore = require('./ragStorePg');
const evalLib = require('./eval');
const semanticCache = require('./semanticCache');
const reranker = require('./reranker');
const { createApproval } = require('./pendingApprovals');

const DEFAULT_MAX_ROUNDS = 6;
const HARD_MAX_ROUNDS = 25; // sanity ceiling regardless of what the client requests

let approvalCounter = 1;

/**
 * Runs one full agent turn (possibly several LLM<->tool rounds), emitting a
 * stream of step events via onEvent for the frontend to visualize live.
 *
 * history: prior generic messages ({role, content, toolCalls?, toolCallId?})
 * for this session, so multi-turn conversations keep context.
 */
async function runTurn(opts, onEvent) {
  const {
    userInput,
    history = [],
    chatProvider,
    chatModel,
    chatConfig,
    autoApprove = false,
    useRag = false,
    ragTopK = 3,
    useReranker = false,
    maxRounds = DEFAULT_MAX_ROUNDS,
    embedProvider,
    embedModel,
    embedConfig,
    enabledTools = [], // names of tools the agent is allowed to call this turn
    runEval = true,
    judgeProvider,
    judgeModel,
    judgeConfig,
    useSemanticCache = false,
    semanticCacheThreshold,
  } = opts;

  const startedAt = Date.now();
  onEvent({ type: 'user_input', content: userInput });

  // `messages` is the array we persist as session history -- it must stay
  // free of ephemeral per-turn additions like the RAG context block, since
  // retrieval is re-run fresh every turn (and should not accumulate stale
  // context from earlier turns, or turns where RAG was toggled off).
  const messages = [...history, { role: 'user', content: userInput }];
  let retrievalResults = { semantic: [], lexical: [], fused: [] };
  let ragSystemMessage = null;

  if (useRag) {
    onEvent({ type: 'rag_start', query: userInput });
    // When reranking, retrieve a larger pool than the final topK -- the
    // reranker needs candidates to actually choose between, not just the
    // hybrid search's own top picks (which it would trivially agree with).
    const retrieveTopK = useReranker ? Math.min(ragTopK * 3, 15) : ragTopK;
    retrievalResults = await ragStore.retrieve(
      { query: userInput, topK: retrieveTopK, embedProvider, embedModel, embedConfig },
      onEvent
    );

    let contextDocs = retrievalResults.fused;
    if (useReranker && retrievalResults.fused.length) {
      onEvent({ type: 'rerank_start', candidateCount: retrievalResults.fused.length });
      const reranked = await reranker.rerank({
        query: userInput,
        candidates: retrievalResults.fused,
        chatProvider,
        chatModel,
        chatConfig,
        topK: ragTopK,
      });
      retrievalResults = { ...retrievalResults, reranked };
      contextDocs = reranked;
      onEvent({ type: 'rerank_result', reranked });
    } else if (useReranker) {
      // no candidates to rerank -- keep the shape consistent for the UI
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

  // Only used to talk to the provider this turn; never persisted.
  const buildApiMessages = () => (ragSystemMessage ? [ragSystemMessage, ...messages] : messages);

  const allTools = tools.listTools().filter((t) => !enabledTools.length || enabledTools.includes(t.name));
  const effectiveMaxRounds = Math.min(HARD_MAX_ROUNDS, Math.max(1, parseInt(maxRounds, 10) || DEFAULT_MAX_ROUNDS));

  const usageTotals = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let round = 0;
  let finalContent = '';
  let cacheHit = false;

  // Semantic cache: looked up ONCE per turn, before round 1, keyed narrowly on
  // {chatProvider, chatModel, enabledTools, RAG context, userInput} -- not the
  // growing conversation history, which would almost never repeat verbatim.
  if (useSemanticCache) {
    onEvent({ type: 'cache_check_start' });
    const hit = await semanticCache.lookup({
      chatProvider,
      chatModel,
      enabledTools,
      ragContextText: ragSystemMessage?.content || null,
      userInput,
      embedProvider,
      embedModel,
      embedConfig,
      threshold: semanticCacheThreshold,
    });
    if (hit) {
      cacheHit = true;
      round = 1;
      finalContent = hit.content;
      for (const k of Object.keys(usageTotals)) {
        if (typeof hit.usage?.[k] === 'number') usageTotals[k] += hit.usage[k];
      }
      messages.push({ role: 'assistant', content: hit.content });
      onEvent({ type: 'cache_hit', score: hit.score });
      onEvent({ type: 'llm_response', round, content: hit.content, toolCalls: [], usage: hit.usage, cached: true });
    } else {
      onEvent({ type: 'cache_miss' });
    }
  }

  while (!cacheHit && round < effectiveMaxRounds) {
    round += 1;
    const apiMessages = buildApiMessages();
    onEvent({ type: 'llm_prompt', round, provider: chatProvider, model: chatModel, messages: sanitize(apiMessages), tools: allTools });

    let response;
    try {
      response = await providers.chat(chatProvider, { model: chatModel, messages: apiMessages, tools: allTools, config: chatConfig });
    } catch (err) {
      onEvent({ type: 'error', round, message: err.message });
      throw err;
    }

    for (const k of Object.keys(usageTotals)) {
      if (typeof response.usage[k] === 'number') usageTotals[k] += response.usage[k];
    }

    onEvent({ type: 'llm_response', round, content: response.content, toolCalls: response.toolCalls, usage: response.usage });

    if (!response.toolCalls || !response.toolCalls.length) {
      finalContent = response.content;
      messages.push({ role: 'assistant', content: response.content });

      // Only cache tool-free, round-1 answers -- anything that used tools is
      // contingent on tool output and isn't safely replayable from the cache.
      if (useSemanticCache && round === 1) {
        semanticCache
          .store({
            chatProvider,
            chatModel,
            enabledTools,
            ragContextText: ragSystemMessage?.content || null,
            userInput,
            embedProvider,
            embedModel,
            embedConfig,
            content: response.content,
            usage: response.usage,
          })
          .catch(() => {});
      }
      break;
    }

    messages.push({ role: 'assistant', content: response.content, toolCalls: response.toolCalls });

    for (const call of response.toolCalls) {
      const approvalId = `appr-${approvalCounter++}`;
      let decision = { approved: true };

      if (!autoApprove) {
        onEvent({ type: 'tool_call_pending', round, approvalId, name: call.name, args: call.args });
        const wait = createApproval(approvalId);
        decision = await wait;
        onEvent({ type: 'tool_call_decided', round, approvalId, approved: decision.approved });
      } else {
        onEvent({ type: 'tool_call_auto_approved', round, approvalId, name: call.name, args: call.args });
      }

      if (!decision.approved) {
        messages.push({ role: 'tool', toolCallId: call.id, content: 'Tool call rejected by user.' });
        onEvent({ type: 'tool_result', round, approvalId, name: call.name, rejected: true });
        continue;
      }

      onEvent({ type: 'tool_executing', round, approvalId, name: call.name, args: call.args });
      try {
        const result = await tools.executeTool(call.name, call.args);
        messages.push({ role: 'tool', toolCallId: call.id, content: JSON.stringify(result) });
        onEvent({ type: 'tool_result', round, approvalId, name: call.name, result });
      } catch (err) {
        messages.push({ role: 'tool', toolCallId: call.id, content: `Error: ${err.message}` });
        onEvent({ type: 'tool_result', round, approvalId, name: call.name, error: err.message });
      }
    }
  }

  // What actually ended up in the prompt as context -- the reranked list
  // when reranking ran, otherwise the plain hybrid-fused list. Eval should
  // score against what the model actually saw, not the pre-rerank pool.
  const effectiveContext = retrievalResults.reranked || retrievalResults.fused;

  const endedAt = Date.now();
  let evaluation = null;
  if (runEval) {
    onEvent({ type: 'eval_start' });
    const metrics = evalLib.heuristics({ startedAt, endedAt, rounds: round, usageTotals, retrievalResults: effectiveContext });
    evaluation = { heuristics: metrics };

    // Agent-level judge (helpfulness/groundedness) runs whenever configured,
    // regardless of RAG. RAG-level RAGAS metrics run additionally when RAG is
    // on -- both can and should be shown together, not one-or-the-other.
    if (judgeProvider && judgeModel) {
      try {
        evaluation.judge = await evalLib.llmJudge({
          judgeProvider,
          judgeModel,
          judgeConfig,
          userInput,
          finalResponse: finalContent,
          retrievedContext: effectiveContext,
        });
      } catch (err) {
        evaluation.judgeError = err.message;
      }
    }

    if (useRag && judgeProvider && judgeModel) {
      try {
        evaluation.ragas = await evalLib.ragasEval({
          judgeProvider,
          judgeModel,
          judgeConfig,
          embedProvider,
          embedModel,
          embedConfig,
          userInput,
          finalResponse: finalContent,
          retrievedContext: effectiveContext,
          referenceAnswer: opts.referenceAnswer,
        });
      } catch (err) {
        evaluation.ragasError = err.message;
      }
    }
    onEvent({ type: 'eval_result', evaluation });
  }

  onEvent({ type: 'turn_complete', finalContent, rounds: round, usage: usageTotals, evaluation });

  return { messages, finalContent, evaluation };
}

// Strip large/non-serializable bits before sending messages to the frontend for display.
function sanitize(messages) {
  return messages.map((m) => ({
    role: m.role,
    content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
    toolCalls: m.toolCalls,
    toolCallId: m.toolCallId,
  }));
}

module.exports = { runTurn };
