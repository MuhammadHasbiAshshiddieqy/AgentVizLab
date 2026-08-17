// Redis-backed semantic cache for LLM calls. Scoped deliberately narrow: looked up
// ONCE per turn, before round 1, keyed on {chatProvider, chatModel, tools, RAG
// context, userInput} -- NOT the growing conversation history or later-round tool
// messages, since those are almost never byte-identical between turns and would
// make the cache effectively never hit. Only tool-free, round-1 answers get stored,
// since answers that depended on tool output aren't safely replayable later.
//
// Storage: one Redis key per {chatProvider,chatModel} pair holding a JSON array of
// entries (capped, newest-appended), rather than a Redis-Stack/RediSearch vector
// index -- keeps the dependency footprint to plain Redis and is simple to debug at
// this app's demo scale.

const Redis = require('ioredis');
const providers = require('../providers');
const { cosineSim } = require('./similarity');

const TTL_SECONDS = parseInt(process.env.SEMANTIC_CACHE_TTL_SECONDS || '3600', 10);
// 0.97 (the original default) turned out too strict in practice: two questions
// asking the exact same thing but phrased differently ("Sebutkan ibu kota
// Kanada." vs "Apa ibu kota Kanada?") scored ~0.964 with nomic-embed-text-v2-moe
// -- just under the old bar, so anything but a byte-identical resend always
// missed. Lowered the default and made it a per-call override (UI-configurable)
// instead of a fixed env-only constant, since the right value is genuinely
// embed-model-dependent and worth letting the user tune empirically.
const DEFAULT_THRESHOLD = parseFloat(process.env.SEMANTIC_CACHE_THRESHOLD || '0.93');
const MAX_ENTRIES = 50;

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', { lazyConnect: false });

function cacheKeyFor(chatProvider, chatModel) {
  return `semcache:${chatProvider}:${chatModel}`;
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

async function readEntries(key) {
  const raw = await redis.get(key);
  if (!raw) return [];
  let entries;
  try {
    entries = JSON.parse(raw);
  } catch {
    return [];
  }
  const cutoff = Date.now() - TTL_SECONDS * 1000;
  return entries.filter((e) => e.storedAt >= cutoff);
}

async function lookup({ chatProvider, chatModel, enabledTools, ragContextText, userInput, embedProvider, embedModel, embedConfig, threshold }) {
  if (!embedProvider) return null;
  const effectiveThreshold = threshold != null ? threshold : DEFAULT_THRESHOLD;
  const key = cacheKeyFor(chatProvider, chatModel);
  const entries = await readEntries(key);
  if (!entries.length) return null;

  const text = canonicalText({ chatProvider, chatModel, enabledTools, ragContextText, userInput });
  const [queryEmbedding] = await providers.embed(embedProvider, { model: embedModel, texts: [text], config: embedConfig });

  let best = null;
  for (const entry of entries) {
    if (!entry.embedding || entry.embedding.length !== queryEmbedding.length) continue;
    const score = cosineSim(queryEmbedding, entry.embedding);
    if (score >= effectiveThreshold && (!best || score > best.score)) {
      best = { score, entry };
    }
  }
  if (!best) return null;
  return { score: best.score, content: best.entry.content, usage: best.entry.usage };
}

async function store({ chatProvider, chatModel, enabledTools, ragContextText, userInput, embedProvider, embedModel, embedConfig, content, usage }) {
  if (!embedProvider) return;
  const key = cacheKeyFor(chatProvider, chatModel);
  const text = canonicalText({ chatProvider, chatModel, enabledTools, ragContextText, userInput });
  const [embedding] = await providers.embed(embedProvider, { model: embedModel, texts: [text], config: embedConfig });

  const entries = await readEntries(key);
  entries.push({ embedding, cacheText: text, content, usage, storedAt: Date.now() });
  while (entries.length > MAX_ENTRIES) entries.shift();

  await redis.set(key, JSON.stringify(entries), 'EX', TTL_SECONDS * 2);
}

module.exports = { lookup, store };
