// LLM-based reranker: takes the query + a pool of hybrid-retrieved candidates
// and asks the chat LLM to score relevance directly. Uses whichever chat
// provider/model is already configured for the turn (not a separate "judge"),
// so it works without evaluation being enabled. A real reranking step (not a
// heuristic) but implemented as a single structured LLM call rather than a
// dedicated cross-encoder model, to avoid a new infra dependency.

const providers = require('../providers');

function safeJson(content) {
  const match = content.match(/\{[\s\S]*\}/);
  try {
    return JSON.parse(match ? match[0] : content);
  } catch {
    return null;
  }
}

// candidates: docs already fused by hybrid search (a larger pool than the
// final topK, so there's something meaningful to rerank). Returns up to
// `topK` docs, reordered, each with `.score` replaced by the LLM's 0-1
// normalized relevance score.
async function rerank({ query, candidates, chatProvider, chatModel, chatConfig, topK }) {
  if (!candidates.length) return candidates;

  const listing = candidates.map((c, i) => `[${i}] ${c.text}`).join('\n\n');
  const prompt = [
    {
      role: 'system',
      content:
        'You are a relevance reranker for a RAG pipeline. Given a user question and a numbered list of ' +
        'retrieved text chunks, score EACH chunk from 0 (irrelevant) to 10 (directly answers the question). ' +
        'Reply ONLY with compact JSON, no prose, no markdown fences: ' +
        '{"scores": [{"index": <int>, "score": <0-10>}, ...]} covering every index exactly once.',
    },
    { role: 'user', content: `Question: ${query}\n\nChunks:\n${listing}` },
  ];

  let scoresByIndex;
  try {
    const result = await providers.chat(chatProvider, { model: chatModel, messages: prompt, tools: [], config: chatConfig });
    const parsed = safeJson(result.content);
    scoresByIndex = new Map();
    if (parsed && Array.isArray(parsed.scores)) {
      for (const s of parsed.scores) {
        if (typeof s.index === 'number' && typeof s.score === 'number') scoresByIndex.set(s.index, s.score);
      }
    }
  } catch {
    // Reranking is an enhancement, not a hard dependency -- on any failure
    // (bad JSON, provider error) fall back to the pre-rerank hybrid order.
    return candidates.slice(0, topK);
  }

  if (!scoresByIndex.size) return candidates.slice(0, topK);

  return candidates
    .map((c, i) => ({ ...c, rerankScore: scoresByIndex.has(i) ? scoresByIndex.get(i) : 0 }))
    .sort((a, b) => b.rerankScore - a.rerankScore)
    .slice(0, topK)
    .map(({ rerankScore, ...c }) => ({ ...c, score: rerankScore / 10 }));
}

module.exports = { rerank };
