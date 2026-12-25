// RediSearch-backed semantic cache for LLM calls (needs redis/redis-stack-server,
// see docker-compose.yml -- plain redis:7-alpine has no vector index support).
// When Redis or RediSearch is unavailable, gracefully falls back to an in-memory
// cosine-similarity cache with per-entry TTL so semantic caching still works out
// of the box (and never spams connection errors or hangs tests).

const Redis = require('ioredis');
const crypto = require('crypto');
const providers = require('../providers');

const TTL_SECONDS = Math.max(10, parseInt(process.env.SEMANTIC_CACHE_TTL_SECONDS || '3600', 10) || 3600);
const DEFAULT_THRESHOLD = parseFloat(process.env.SEMANTIC_CACHE_THRESHOLD || '0.93');

let redis = null;
let mode = 'uninitialized'; // 'uninitialized' | 'redis' | 'memory'
let lastError = null;
let initPromise = null;

// In-memory fallback: partitionName -> Map<key, { embedding, content, usage, userInput, expiresAt }>
const memoryPartitions = new Map();
const stats = { hits: 0, misses: 0, stores: 0 };

function sanitize(s) {
  return String(s ?? '').replace(/[^a-zA-Z0-9]/g, '_');
}

function partitionOf({ chatProvider, chatModel, embedProvider, embedModel }) {
  const name = `semcache_${sanitize(chatProvider)}_${sanitize(chatModel)}_${sanitize(embedProvider)}_${sanitize(embedModel)}`;
  return { name, indexName: `idx_${name}`, keyPrefix: `${name}:` };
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

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

function pruneMemory() {
  const now = Date.now();
  for (const [partName, entries] of memoryPartitions.entries()) {
    for (const [key, item] of entries.entries()) {
      if (item.expiresAt <= now) entries.delete(key);
    }
    if (entries.size === 0) memoryPartitions.delete(partName);
  }
}

function getRedisClient() {
  if (!redis) {
    redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      retryStrategy: () => null, // don't spin retries in background when offline
    });
    redis.on('error', () => {
      // Handled explicitly in init()/lookup()/store().
    });
  }
  return redis;
}

async function init() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const client = getRedisClient();
      if (client.status === 'wait' || client.status === 'close' || client.status === 'end') {
        await client.connect();
      }
      await client.ping();
      await client.call('FT._LIST');
      mode = 'redis';
      lastError = null;
    } catch (err) {
      if (process.env.STRICT_DB === 'true') throw err;
      mode = 'memory';
      lastError = err.message;
      try {
        if (redis) {
          redis.disconnect();
          redis = null;
        }
      } catch {
        redis = null;
      }
    }
    return getStatus();
  })();
  const res = await initPromise;
  initPromise = null;
  return res;
}

async function ensureReady() {
  if (mode === 'uninitialized') await init();
}

async function ensureIndex(indexName, keyPrefix, dim) {
  try {
    await getRedisClient().call(
      'ft.create', indexName,
      'ON', 'HASH', 'PREFIX', '1', keyPrefix,
      'SCHEMA', 'embedding', 'VECTOR', 'HNSW', '6',
      'TYPE', 'FLOAT32', 'DIM', String(dim), 'DISTANCE_METRIC', 'COSINE'
    );
  } catch (err) {
    if (!/Index already exists/i.test(err.message)) throw err;
  }
}

async function lookup({
  chatProvider,
  chatModel,
  enabledTools,
  ragContextText,
  userInput,
  embedProvider,
  embedModel,
  embedConfig,
  threshold,
  signal,
}) {
  if (!embedProvider) return null;
  await ensureReady();

  const parsedThreshold = threshold != null ? Number(threshold) : DEFAULT_THRESHOLD;
  const effectiveThreshold = Number.isFinite(parsedThreshold) ? Math.min(1, Math.max(0, parsedThreshold)) : DEFAULT_THRESHOLD;
  const { name, indexName } = partitionOf({ chatProvider, chatModel, embedProvider, embedModel });

  const text = canonicalText({ chatProvider, chatModel, enabledTools, ragContextText, userInput });
  const [queryEmbedding] = await providers.embed(embedProvider, {
    model: embedModel,
    texts: [text],
    config: embedConfig,
    signal,
  });

  if (mode === 'memory') {
    pruneMemory();
    const entries = memoryPartitions.get(name);
    if (!entries || entries.size === 0) {
      stats.misses += 1;
      return null;
    }
    let best = null;
    for (const item of entries.values()) {
      const score = cosineSimilarity(queryEmbedding, item.embedding);
      if (!best || score > best.score) {
        best = { score, content: item.content, usage: item.usage, matchedQuery: item.userInput };
      }
    }
    if (!best || best.score < effectiveThreshold) {
      stats.misses += 1;
      return null;
    }
    stats.hits += 1;
    return best;
  }

  let reply;
  try {
    reply = await getRedisClient().call(
      'ft.search', indexName,
      '*=>[KNN 1 @embedding $BLOB AS score]',
      'PARAMS', '2', 'BLOB', toVectorBuffer(queryEmbedding),
      'SORTBY', 'score', 'ASC',
      'RETURN', '4', 'content', 'usage', 'userInput', 'score',
      'DIALECT', '2'
    );
  } catch (err) {
    if (/no such index/i.test(err.message)) {
      stats.misses += 1;
      return null;
    }
    throw err;
  }

  const [, , fields] = reply;
  if (!fields) {
    stats.misses += 1;
    return null;
  }

  const doc = {};
  for (let i = 0; i < fields.length; i += 2) doc[fields[i]] = fields[i + 1];

  const distance = parseFloat(doc.score);
  const score = 1 - distance;
  if (!Number.isFinite(score) || score < effectiveThreshold) {
    stats.misses += 1;
    return null;
  }

  stats.hits += 1;
  let parsedUsage = null;
  try {
    parsedUsage = doc.usage ? JSON.parse(doc.usage) : null;
  } catch {
    parsedUsage = null;
  }
  return { score, content: doc.content, usage: parsedUsage, matchedQuery: doc.userInput || null };
}

async function store({
  chatProvider,
  chatModel,
  enabledTools,
  ragContextText,
  userInput,
  embedProvider,
  embedModel,
  embedConfig,
  content,
  usage,
  signal,
}) {
  if (!embedProvider) return;
  await ensureReady();

  const { name, indexName, keyPrefix } = partitionOf({ chatProvider, chatModel, embedProvider, embedModel });
  const text = canonicalText({ chatProvider, chatModel, enabledTools, ragContextText, userInput });
  const [embedding] = await providers.embed(embedProvider, {
    model: embedModel,
    texts: [text],
    config: embedConfig,
    signal,
  });

  if (mode === 'memory') {
    pruneMemory();
    if (!memoryPartitions.has(name)) memoryPartitions.set(name, new Map());
    const id = crypto.randomUUID();
    memoryPartitions.get(name).set(id, {
      embedding,
      content,
      usage,
      userInput,
      expiresAt: Date.now() + TTL_SECONDS * 1000,
    });
    stats.stores += 1;
    return;
  }

  const client = getRedisClient();
  await ensureIndex(indexName, keyPrefix, embedding.length);

  const key = `${keyPrefix}${crypto.randomUUID()}`;
  await client.hset(key, {
    embedding: toVectorBuffer(embedding),
    content,
    usage: JSON.stringify(usage || {}),
    userInput: userInput || '',
    storedAt: String(Date.now()),
  });
  await client.expire(key, TTL_SECONDS);
  stats.stores += 1;
}

async function countEntries() {
  if (mode === 'memory') {
    pruneMemory();
    let total = 0;
    for (const m of memoryPartitions.values()) total += m.size;
    return total;
  }
  if (mode !== 'redis') return 0;
  try {
    const client = getRedisClient();
    let cursor = '0';
    let count = 0;
    do {
      const [next, keys] = await client.scan(cursor, 'MATCH', 'semcache_*', 'COUNT', 200);
      cursor = next;
      count += keys.length;
    } while (cursor !== '0');
    return count;
  } catch {
    return 0;
  }
}

async function getStats() {
  await ensureReady();
  const entries = await countEntries();
  return {
    mode,
    entries,
    hits: stats.hits,
    misses: stats.misses,
    stores: stats.stores,
    ttlSeconds: TTL_SECONDS,
    defaultThreshold: DEFAULT_THRESHOLD,
    error: lastError,
  };
}

function getStatus() {
  return {
    mode,
    connected: mode === 'redis',
    ttlSeconds: TTL_SECONDS,
    defaultThreshold: DEFAULT_THRESHOLD,
    error: lastError,
  };
}

async function clear() {
  await ensureReady();
  if (mode === 'memory') {
    memoryPartitions.clear();
  } else if (mode === 'redis') {
    const client = getRedisClient();
    const indices = await client.call('FT._LIST');
    for (const idx of indices || []) {
      if (String(idx).startsWith('idx_semcache_')) {
        await client.call('FT.DROPINDEX', idx, 'DD').catch(() => {});
      }
    }
    let cursor = '0';
    do {
      const [next, keys] = await client.scan(cursor, 'MATCH', 'semcache_*', 'COUNT', 200);
      cursor = next;
      if (keys.length) await client.del(...keys);
    } while (cursor !== '0');
  }
  stats.hits = 0;
  stats.misses = 0;
  stats.stores = 0;
  return getStats();
}

async function close() {
  if (redis) {
    try {
      await redis.quit();
    } catch {
      redis.disconnect();
    }
    redis = null;
  }
}

module.exports = {
  init,
  lookup,
  store,
  getStats,
  getStatus,
  clear,
  close,
};
