// LLM-based reranker: takes the query + a pool of hybrid-retrieved candidates
// and asks the chat LLM to score relevance directly. Uses whichever chat
// provider/model is already configured for the turn, so it works without
// evaluation being enabled.

const providers = require('../providers');
const { extractJsonObject } = require('./eval');

function safeJson(content) {
  return extractJsonObject(content);
}

function clampScore(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(10, Math.max(0, n));
}

// candidates: docs already fused by hybrid search (a larger pool than the
// final topK). Returns up to `topK` docs, reordered, each with `.score`
// replaced by the LLM's 0-1 normalized relevance score.
async function rerank({ query, candidates, chatProvider, chatModel, chatConfig, topK, signal }) {
  if (!Array.isArray(candidates) || !candidates.length) return [];
  const safeTopK = Math.max(1, parseInt(topK, 10) || candidates.length);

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

  const scoresByIndex = new Map();
  try {
    const result = await providers.chat(chatProvider, {
      model: chatModel,
      messages: prompt,
      tools: [],
      config: chatConfig,
      temperature: 0,
      signal,
    });
    const parsed = safeJson(result.content);
    if (parsed && Array.isArray(parsed.scores)) {
      for (const s of parsed.scores) {
        if (s && typeof s.index === 'number' && Number.isInteger(s.index) && s.index >= 0 && s.index < candidates.length) {
          if (typeof s.score === 'number' || (typeof s.score === 'string' && s.score.trim() !== '')) {
            scoresByIndex.set(s.index, clampScore(s.score));
          }
        }
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    // Reranking is an enhancement -- fall back to pre-rerank hybrid order.
    return candidates.slice(0, safeTopK);
  }

  if (!scoresByIndex.size) return candidates.slice(0, safeTopK);

  return candidates
    .map((c, i) => ({
      ...c,
      priorScore: c.score,
      rerankScore: scoresByIndex.has(i) ? scoresByIndex.get(i) : 0,
    }))
    .sort((a, b) => b.rerankScore - a.rerankScore)
    .slice(0, safeTopK)
    .map(({ rerankScore, ...c }) => ({ ...c, score: rerankScore / 10 }));
}

module.exports = { rerank, safeJson };
