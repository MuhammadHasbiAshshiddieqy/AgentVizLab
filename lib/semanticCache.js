// RediSearch-backed semantic cache for LLM calls (needs redis/redis-stack-server,
// see docker-compose.yml -- plain redis:7-alpine has no vector index support).
// Scoped deliberately narrow: looked up ONCE per turn, before round 1, keyed on
// {chatProvider, chatModel, tools, RAG context, userInput} -- NOT the growing
// conversation history or later-round tool messages, since those are almost
// never byte-identical between turns and would make the cache effectively
// never hit. Only tool-free, round-1 answers get stored, since answers that
// depended on tool output aren't safely replayable later.
//
// Storage: one RediSearch HNSW vector index + key-prefix per full
// {chatProvider, chatModel, embedProvider, embedModel} tuple. A vector index's
// dimension is fixed at creation time (same constraint as pgvector in
// lib/ragStorePg.js's RAG_EMBED_DIM), so each distinct embed model gets its own
// index; partitioning the key prefix by chat provider/model too means no
// RediSearch TAG-field filtering (and its escaping rules for characters like
// ":" in model names, e.g. "gemma4:e2b-mlx") is needed at query time -- the
// prefix alone scopes a lookup to the right partition.

const Redis = require('ioredis');
const crypto = require('crypto');
const providers = require('../providers');

const TTL_SECONDS = parseInt(process.env.SEMANTIC_CACHE_TTL_SECONDS || '3600', 10);
// 0.97 (the original default) turned out too strict in practice: two questions
// asking the exact same thing but phrased differently ("Sebutkan ibu kota
// Kanada." vs "Apa ibu kota Kanada?") scored ~0.964 with nomic-embed-text-v2-moe
// -- just under the old bar, so anything but a byte-identical resend always
// missed. Lowered the default and made it a per-call override (UI-configurable)
// instead of a fixed env-only constant, since the right value is genuinely
// embed-model-dependent and worth letting the user tune empirically.
const DEFAULT_THRESHOLD = parseFloat(process.env.SEMANTIC_CACHE_THRESHOLD || '0.93');

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { lazyConnect: false });

function sanitize(s) {
  return String(s).replace(/[^a-zA-Z0-9]/g, '_');
}

function partitionOf({ chatProvider, chatModel, embedProvider, embedModel }) {
  const name = `semcache_${sanitize(chatProvider)}_${sanitize(chatModel)}_${sanitize(embedProvider)}_${sanitize(embedModel)}`;
  return { indexName: `idx_${name}`, keyPrefix: `${name}:` };
}

function canonicalText({ chatProvider, chatModel, enabledTools, ragContextText, userInput }) {
  return JSON.stringify({
    chatProvider,
    chatModel,
    tools: [...(enabledTools || [])].sort(),
    ragContextText: ragContextText || null,
    userInput,
  });
}

function toVectorBuffer(embedding) {
  return Buffer.from(Float32Array.from(embedding).buffer);
}

async function ensureIndex(indexName, keyPrefix, dim) {
  try {
    await redis.call(
      'ft.create', indexName,
      'ON', 'HASH', 'PREFIX', '1', keyPrefix,
      'SCHEMA', 'embedding', 'VECTOR', 'HNSW', '6',
      'TYPE', 'FLOAT32', 'DIM', String(dim), 'DISTANCE_METRIC', 'COSINE'
    );
  } catch (err) {
    if (!/Index already exists/i.test(err.message)) throw err;
  }
}

async function lookup({ chatProvider, chatModel, enabledTools, ragContextText, userInput, embedProvider, embedModel, embedConfig, threshold }) {
  if (!embedProvider) return null;
  const effectiveThreshold = threshold != null ? threshold : DEFAULT_THRESHOLD;
  const { indexName } = partitionOf({ chatProvider, chatModel, embedProvider, embedModel });

  const text = canonicalText({ chatProvider, chatModel, enabledTools, ragContextText, userInput });
  const [queryEmbedding] = await providers.embed(embedProvider, { model: embedModel, texts: [text], config: embedConfig });

  let reply;
  try {
    reply = await redis.call(
      'ft.search', indexName,
      '*=>[KNN 1 @embedding $BLOB AS score]',
      'PARAMS', '2', 'BLOB', toVectorBuffer(queryEmbedding),
      'SORTBY', 'score', 'ASC',
      'RETURN', '3', 'content', 'usage', 'score',
      'DIALECT', '2'
    );
  } catch (err) {
    if (/no such index/i.test(err.message)) return null; // nothing stored for this partition yet
    throw err;
  }

  const [, , fields] = reply;
  if (!fields) return null; // 0 results -> reply is just [0], no id/fields pair

  const doc = {};
  for (let i = 0; i < fields.length; i += 2) doc[fields[i]] = fields[i + 1];

  const distance = parseFloat(doc.score); // RediSearch COSINE = 1 - cosine_similarity, range [0,2]
  const score = 1 - distance;
  if (score < effectiveThreshold) return null;

  return { score, content: doc.content, usage: JSON.parse(doc.usage) };
}

async function store({ chatProvider, chatModel, enabledTools, ragContextText, userInput, embedProvider, embedModel, embedConfig, content, usage }) {
  if (!embedProvider) return;
  const { indexName, keyPrefix } = partitionOf({ chatProvider, chatModel, embedProvider, embedModel });
  const text = canonicalText({ chatProvider, chatModel, enabledTools, ragContextText, userInput });
  const [embedding] = await providers.embed(embedProvider, { model: embedModel, texts: [text], config: embedConfig });

  await ensureIndex(indexName, keyPrefix, embedding.length);

  const key = `${keyPrefix}${crypto.randomUUID()}`;
  await redis.hset(key, {
    embedding: toVectorBuffer(embedding),
    content,
    usage: JSON.stringify(usage),
    storedAt: Date.now(),
  });
  await redis.expire(key, TTL_SECONDS);
}

module.exports = { lookup, store };
