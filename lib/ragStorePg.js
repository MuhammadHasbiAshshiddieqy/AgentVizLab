// Postgres-backed hybrid RAG store: pgvector for semantic search, native full-text
// search (tsvector/ts_rank_cd) for lexical/BM25-style search, fused with Reciprocal
// Rank Fusion (RRF) in JS. When Postgres is unavailable (and STRICT_DB !== 'true'),
// gracefully falls back to a local JSON-persisted hybrid store (cosine similarity
// + BM25 lexical scoring + the exact same RRF fuse()).

const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const providers = require('../providers');

const RAG_EMBED_DIM = parseInt(process.env.RAG_EMBED_DIM || '1536', 10);
const CANDIDATE_POOL = parseInt(process.env.RAG_HYBRID_CANDIDATE_POOL || '20', 10);
const RRF_K = parseInt(process.env.RRF_K || '60', 10);

const STOPWORDS = new Set([
  // English
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'to', 'of', 'in', 'on', 'for', 'with', 'as', 'at', 'by', 'from',
  'and', 'or', 'not', 'but', 'if', 'then', 'that', 'this', 'it', 'its',
  'what', 'how', 'why', 'when', 'where', 'which', 'who', 'whom',
  'do', 'does', 'did', 'can', 'could', 'should', 'would', 'will', 'may', 'might',
  // Indonesian
  'di', 'ke', 'dari', 'yang', 'dan', 'atau', 'apa', 'bagaimana', 'kapan',
  'dimana', 'siapa', 'mengapa', 'kenapa', 'adalah', 'itu', 'ini', 'untuk',
  'dengan', 'pada', 'dalam', 'bisa', 'dapat', 'ada', 'jika', 'tidak', 'saya', 'anda',
]);

let pool = null;
let mode = 'uninitialized'; // 'uninitialized' | 'postgres' | 'local'
let lastError = null;
let localChunks = [];
let nextLocalId = 1;

function dataFilePath() {
  const dir = process.env.AGENTVIZ_DATA_DIR || path.join(process.cwd(), '.agentviz-data');
  return path.join(dir, 'rag_chunks.json');
}

function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 3000,
    });
    pool.on('error', () => {});
  }
  return pool;
}

function loadLocal() {
  try {
    const file = dataFilePath();
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed.chunks)) {
        localChunks = parsed.chunks;
        nextLocalId = Math.max(1, ...localChunks.map((c) => (Number(c.id) || 0) + 1));
      }
    }
  } catch {
    localChunks = [];
    nextLocalId = 1;
  }
}

function saveLocal() {
  try {
    const file = dataFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ chunks: localChunks }, null, 2));
  } catch {
    // Non-fatal in read-only environments.
  }
}

function vectorNorm(vec) {
  if (!Array.isArray(vec) || !vec.length) return 0;
  let sum = 0;
  for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  return Math.sqrt(sum);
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

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .match(/[\p{L}\p{N}_]+/gu) || [];
}

function buildLexicalTsQuery(query) {
  const raw = [...new Set(tokenize(query))];
  if (!raw.length) return '';
  const filtered = raw.filter((t) => t.length > 1 && !STOPWORDS.has(t));
  const tokens = filtered.length ? filtered : raw;
  return tokens
    .map((t) => t.replace(/[^a-zA-Z0-9_\p{L}\p{N}]/gu, ''))
    .filter(Boolean)
    .join(' | ');
}

// Lightweight BM25 implementation for the local fallback store.
function bm25Search(query, docs, limit = CANDIDATE_POOL) {
  if (!docs.length) return [];
  const rawTerms = [...new Set(tokenize(query))];
  const filtered = rawTerms.filter((t) => t.length > 1 && !STOPWORDS.has(t));
  const queryTerms = filtered.length ? filtered : rawTerms;
  if (!queryTerms.length) return [];

  const k1 = 1.5;
  const b = 0.75;
  const tokenizedDocs = docs.map((d) => tokenize(d.text));
  const avgDl = tokenizedDocs.reduce((s, t) => s + t.length, 0) / docs.length || 1;

  const df = new Map();
  for (const tokens of tokenizedDocs) {
    const uniq = new Set(tokens);
    for (const term of queryTerms) {
      if (uniq.has(term)) df.set(term, (df.get(term) || 0) + 1);
    }
  }

  const scored = [];
  for (let i = 0; i < docs.length; i++) {
    const tokens = tokenizedDocs[i];
    const tf = new Map();
    for (const tok of tokens) tf.set(tok, (tf.get(tok) || 0) + 1);

    let score = 0;
    for (const term of queryTerms) {
      const freq = tf.get(term) || 0;
      if (freq === 0) continue;
      const docFreq = df.get(term) || 0;
      const idf = Math.log((docs.length - docFreq + 0.5) / (docFreq + 0.5) + 1);
      const denom = freq + k1 * (1 - b + b * (tokens.length / avgDl));
      score += idf * ((freq * (k1 + 1)) / denom);
    }

    if (score > 0) {
      const d = docs[i];
      scored.push({
        id: d.id,
        text: d.text,
        score,
        metadata: { sourceName: d.source_name, chunkIndex: d.chunk_index },
      });
    }
  }

  return scored.sort((a, b2) => b2.score - a.score).slice(0, limit);
}

async function ensureSchema() {
  try {
    const p = getPool();
    await p.query('CREATE EXTENSION IF NOT EXISTS vector');
    await p.query(`
      CREATE TABLE IF NOT EXISTS rag_chunks (
        id serial PRIMARY KEY,
        source_name text NOT NULL,
        chunk_index int NOT NULL,
        text text NOT NULL,
        embedding vector(${RAG_EMBED_DIM}) NOT NULL,
        tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', text)) STORED,
        created_at timestamptz DEFAULT now()
      )
    `);
    await p.query("ALTER TABLE rag_chunks ADD COLUMN IF NOT EXISTS chunk_strategy text DEFAULT 'fixed'");
    await p.query('ALTER TABLE rag_chunks ADD COLUMN IF NOT EXISTS chunk_size int');
    await p.query('ALTER TABLE rag_chunks ADD COLUMN IF NOT EXISTS chunk_overlap int');
    await p.query('CREATE INDEX IF NOT EXISTS rag_chunks_embedding_hnsw ON rag_chunks USING hnsw (embedding vector_cosine_ops)');
    await p.query('CREATE INDEX IF NOT EXISTS rag_chunks_tsv_gin ON rag_chunks USING GIN (tsv)');
    mode = 'postgres';
    lastError = null;
  } catch (err) {
    if (process.env.STRICT_DB === 'true') throw err;
    mode = 'local';
    lastError = err.message;
    loadLocal();
    if (pool) {
      await pool.end().catch(() => {});
      pool = null;
    }
    console.warn(`[ragStore] Postgres unreachable (${err.message}) -- using local hybrid fallback store.`);
  }
  return getStatus();
}

async function ensureReady() {
  if (mode === 'uninitialized') await ensureSchema();
}

// --- Chunking strategies -----------------------------------------------

function clampChunkOptions(chunkSize = 500, overlap = 80) {
  const parsedSize = parseInt(chunkSize, 10);
  const safeSize = Math.max(1, Math.min(10000, Number.isFinite(parsedSize) ? parsedSize : 500));
  const parsedOverlap = parseInt(overlap, 10);
  const safeOverlap = Math.max(0, Math.min(Number.isFinite(parsedOverlap) ? parsedOverlap : 80, safeSize - 1));
  return { chunkSize: safeSize, overlap: safeOverlap };
}

function chunkTextFixed(text, chunkSize, overlap) {
  const chunks = [];
  let start = 0;
  const step = Math.max(1, chunkSize - overlap);
  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length);
    chunks.push(text.slice(start, end));
    if (end === text.length) break;
    start += step;
  }
  return chunks;
}

function splitKeepingDelimiter(text, regex) {
  const parts = [];
  let lastIndex = 0;
  let match;
  const re = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : `${regex.flags}g`);
  while ((match = re.exec(text))) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    const end = match.index + match[0].length;
    parts.push(text.slice(lastIndex, end));
    lastIndex = end;
  }
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts.filter((p) => p.length > 0);
}

function recursiveSplit(text, chunkSize) {
  if (text.length <= chunkSize) return [text];
  let pieces = splitKeepingDelimiter(text, /\n\s*\n/);
  if (pieces.length <= 1) pieces = splitKeepingDelimiter(text, /\n/);
  if (pieces.length <= 1) pieces = splitKeepingDelimiter(text, /[.!?]+\s+/);
  if (pieces.length <= 1) return chunkTextFixed(text, chunkSize, 0);

  const result = [];
  for (const piece of pieces) {
    if (piece.length > chunkSize) result.push(...recursiveSplit(piece, chunkSize));
    else result.push(piece);
  }
  return result;
}

function packWithOverlap(pieces, chunkSize, overlap) {
  const chunks = [];
  let current = '';
  for (const piece of pieces) {
    if (current && current.length + piece.length > chunkSize) {
      const trimmed = current.trim();
      if (trimmed) chunks.push(trimmed);
      if (overlap > 0) {
        const base = current.trimEnd();
        const maxTail = Math.max(0, Math.min(overlap, chunkSize - piece.length - 1));
        const tail = maxTail > 0 ? base.slice(Math.max(0, base.length - maxTail)) : '';
        const sep = tail && !/\s$/.test(tail) && !/^\s/.test(piece) ? ' ' : '';
        current = tail + sep + piece;
      } else {
        current = piece;
      }
    } else {
      if (current && !/\s$/.test(current) && !/^\s/.test(piece)) {
        current += ' ' + piece;
      } else {
        current += piece;
      }
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

function chunkText(text, { chunkSize = 500, overlap = 80, strategy = 'fixed' } = {}) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  const opts = clampChunkOptions(chunkSize, overlap);
  if (strategy === 'recursive') {
    return packWithOverlap(recursiveSplit(clean, opts.chunkSize), opts.chunkSize, opts.overlap);
  }
  return chunkTextFixed(clean, opts.chunkSize, opts.overlap);
}

function toVectorLiteral(embedding) {
  return `[${embedding.join(',')}]`;
}

// Ingests raw text: chunk -> embed -> store. Reports progress via onEvent.
async function ingest(
  { text, sourceName, embedProvider, embedModel, embedConfig, chunkSize = 500, overlap = 80, strategy = 'fixed', signal },
  onEvent = () => {}
) {
  await ensureReady();
  const safeStrategy = strategy === 'recursive' ? 'recursive' : 'fixed';
  const clamped = clampChunkOptions(chunkSize, overlap);
  const chunks = chunkText(text, { chunkSize: clamped.chunkSize, overlap: clamped.overlap, strategy: safeStrategy });
  if (!chunks.length) {
    throw new Error('Cannot ingest empty or whitespace-only text.');
  }

  onEvent({
    type: 'rag_chunked',
    sourceName,
    chunkCount: chunks.length,
    strategy: safeStrategy,
    chunkSize: clamped.chunkSize,
    overlap: clamped.overlap,
  });

  const embeddings = await providers.embed(embedProvider, {
    model: embedModel,
    texts: chunks,
    config: embedConfig,
    signal,
  });
  if (!Array.isArray(embeddings) || embeddings.length !== chunks.length || !Array.isArray(embeddings[0])) {
    throw new Error(`Embedding provider ${embedProvider}/${embedModel} returned an invalid embedding batch.`);
  }

  const dim = embeddings[0].length;
  onEvent({
    type: 'rag_embedded',
    sourceName,
    chunkCount: chunks.length,
    provider: embedProvider,
    model: embedModel,
    dimensions: dim,
    norm: Number(vectorNorm(embeddings[0]).toFixed(4)),
    embeddingPreview: embeddings[0].slice(0, 32).map((v) => Number(Number(v).toFixed(5))),
  });

  if (mode === 'postgres' && dim !== RAG_EMBED_DIM) {
    throw new Error(
      `Embedding dim ${dim} from ${embedProvider}/${embedModel} does not match ` +
      `RAG_EMBED_DIM=${RAG_EMBED_DIM} -- either set RAG_EMBED_DIM=${dim} and ` +
      `\`TRUNCATE rag_chunks\` (then restart), or pick an embed provider/model that produces ${RAG_EMBED_DIM}-dim vectors.`
    );
  }

  const added = [];
  if (mode === 'local') {
    for (let i = 0; i < chunks.length; i++) {
      const row = {
        id: nextLocalId++,
        source_name: sourceName,
        chunk_index: i,
        text: chunks[i],
        embedding: embeddings[i],
        chunk_strategy: safeStrategy,
        chunk_size: clamped.chunkSize,
        chunk_overlap: clamped.overlap,
        created_at: new Date().toISOString(),
      };
      localChunks.push(row);
      added.push({
        id: row.id,
        text: row.text,
        metadata: {
          sourceName,
          chunkIndex: i,
          strategy: safeStrategy,
          chunkSize: clamped.chunkSize,
          overlap: clamped.overlap,
          dimensions: dim,
        },
      });
    }
    saveLocal();
    onEvent({ type: 'rag_stored', sourceName, totalDocs: localChunks.length, mode: 'local' });
    return added;
  }

  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    for (let i = 0; i < chunks.length; i++) {
      const res = await client.query(
        `INSERT INTO rag_chunks (source_name, chunk_index, text, embedding, chunk_strategy, chunk_size, chunk_overlap)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [sourceName, i, chunks[i], toVectorLiteral(embeddings[i]), safeStrategy, clamped.chunkSize, clamped.overlap]
      );
      added.push({
        id: res.rows[0].id,
        text: chunks[i],
        metadata: {
          sourceName,
          chunkIndex: i,
          strategy: safeStrategy,
          chunkSize: clamped.chunkSize,
          overlap: clamped.overlap,
          dimensions: dim,
        },
      });
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const countRes = await getPool().query('SELECT COUNT(*)::int AS n FROM rag_chunks');
  onEvent({ type: 'rag_stored', sourceName, totalDocs: countRes.rows[0].n, mode: 'postgres' });
  return added;
}

function fuse(semantic, lexical, topK) {
  const scores = new Map(); // id -> { doc, score }
  semantic.forEach((d, i) => scores.set(d.id, { doc: d, score: 1 / (RRF_K + i + 1) }));
  lexical.forEach((d, i) => {
    const cur = scores.get(d.id) || { doc: d, score: 0 };
    cur.score += 1 / (RRF_K + i + 1);
    scores.set(d.id, cur);
  });
  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map(({ doc, score }) => ({ ...doc, score }));
}

function rowToDoc(row) {
  return {
    id: row.id,
    text: row.text,
    score: Number(row.score),
    metadata: { sourceName: row.source_name, chunkIndex: row.chunk_index },
  };
}

async function retrieve({ query, topK = 3, embedProvider, embedModel, embedConfig, signal }, onEvent = () => {}) {
  await ensureReady();
  const safeTopK = Math.max(1, Math.min(20, parseInt(topK, 10) || 3));
  const poolSize = Math.max(safeTopK, CANDIDATE_POOL);

  if (mode === 'local') {
    if (localChunks.length === 0) {
      const empty = { semantic: [], lexical: [], fused: [] };
      onEvent({ type: 'rag_retrieval', query, ...empty, mode: 'local', note: 'No documents ingested yet.' });
      return empty;
    }
    const [queryEmbedding] = await providers.embed(embedProvider, {
      model: embedModel,
      texts: [query],
      config: embedConfig,
      signal,
    });
    const compatible = localChunks.filter((c) => Array.isArray(c.embedding) && c.embedding.length === queryEmbedding.length);
    const note = compatible.length < localChunks.length
      ? `${localChunks.length - compatible.length} chunk(s) skipped due to embedding dimension mismatch.`
      : undefined;

    const semanticAll = compatible
      .map((c) => ({
        id: c.id,
        text: c.text,
        score: cosineSimilarity(queryEmbedding, c.embedding),
        metadata: { sourceName: c.source_name, chunkIndex: c.chunk_index },
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, poolSize);

    const lexicalAll = bm25Search(query, localChunks, poolSize);
    const semantic = semanticAll.slice(0, safeTopK);
    const lexical = lexicalAll.slice(0, safeTopK);
    const fused = fuse(semanticAll, lexicalAll, safeTopK);

    onEvent({ type: 'rag_retrieval', query, semantic, lexical, fused, mode: 'local', ...(note ? { note } : {}) });
    return { semantic, lexical, fused, ...(note ? { note } : {}) };
  }

  const countRes = await getPool().query('SELECT COUNT(*)::int AS n FROM rag_chunks');
  if (countRes.rows[0].n === 0) {
    const empty = { semantic: [], lexical: [], fused: [] };
    onEvent({ type: 'rag_retrieval', query, ...empty, mode: 'postgres', note: 'No documents ingested yet.' });
    return empty;
  }

  const [queryEmbedding] = await providers.embed(embedProvider, {
    model: embedModel,
    texts: [query],
    config: embedConfig,
    signal,
  });
  if (!Array.isArray(queryEmbedding) || queryEmbedding.length !== RAG_EMBED_DIM) {
    throw new Error(
      `Query embedding dim ${queryEmbedding?.length ?? 0} from ${embedProvider}/${embedModel} does not match ` +
      `RAG_EMBED_DIM=${RAG_EMBED_DIM}. Switch embedding provider/model or re-index with matching RAG_EMBED_DIM.`
    );
  }

  const semanticRes = await getPool().query(
    `SELECT id, source_name, chunk_index, text, 1 - (embedding <=> $1::vector) AS score
     FROM rag_chunks ORDER BY embedding <=> $1::vector LIMIT $2`,
    [toVectorLiteral(queryEmbedding), poolSize]
  );

  const tsQuery = buildLexicalTsQuery(query);
  let lexicalRows = [];
  if (tsQuery) {
    const lexicalRes = await getPool().query(
      `SELECT id, source_name, chunk_index, text, ts_rank_cd(tsv, to_tsquery('simple', $1), 32) AS score
       FROM rag_chunks WHERE tsv @@ to_tsquery('simple', $1)
       ORDER BY score DESC LIMIT $2`,
      [tsQuery, poolSize]
    );
    lexicalRows = lexicalRes.rows;
  }

  const semanticAll = semanticRes.rows.map(rowToDoc);
  const lexicalAll = lexicalRows.map(rowToDoc);
  const semantic = semanticAll.slice(0, safeTopK);
  const lexical = lexicalAll.slice(0, safeTopK);
  const fused = fuse(semanticAll, lexicalAll, safeTopK);

  onEvent({ type: 'rag_retrieval', query, semantic, lexical, fused, mode: 'postgres' });
  return { semantic, lexical, fused };
}

async function listDocs() {
  await ensureReady();
  if (mode === 'local') {
    return [...localChunks]
      .sort((a, b) => a.id - b.id)
      .map((r) => ({
        id: r.id,
        text: r.text,
        metadata: {
          sourceName: r.source_name,
          chunkIndex: r.chunk_index,
          strategy: r.chunk_strategy,
          chunkSize: r.chunk_size,
          overlap: r.chunk_overlap,
          dimensions: Array.isArray(r.embedding) ? r.embedding.length : null,
        },
      }));
  }
  const res = await getPool().query(
    'SELECT id, source_name, chunk_index, text, chunk_strategy, chunk_size, chunk_overlap FROM rag_chunks ORDER BY id'
  );
  return res.rows.map((r) => ({
    id: r.id,
    text: r.text,
    metadata: {
      sourceName: r.source_name,
      chunkIndex: r.chunk_index,
      strategy: r.chunk_strategy,
      chunkSize: r.chunk_size,
      overlap: r.chunk_overlap,
    },
  }));
}

async function listSources() {
  const docs = await listDocs();
  const bySource = new Map();
  for (const d of docs) {
    const key = d.metadata.sourceName || 'unknown';
    if (!bySource.has(key)) {
      bySource.set(key, {
        sourceName: key,
        chunkCount: 0,
        totalChars: 0,
        strategy: d.metadata.strategy || 'fixed',
        chunkSize: d.metadata.chunkSize ?? null,
        overlap: d.metadata.overlap ?? null,
        chunkIds: [],
      });
    }
    const entry = bySource.get(key);
    entry.chunkCount += 1;
    entry.totalChars += d.text.length;
    entry.chunkIds.push(d.id);
  }
  return [...bySource.values()];
}

async function removeBySource(sourceName) {
  await ensureReady();
  const name = String(sourceName || '').trim();
  if (!name) return { removed: 0 };
  if (mode === 'local') {
    const before = localChunks.length;
    localChunks = localChunks.filter((c) => c.source_name !== name);
    saveLocal();
    return { removed: before - localChunks.length };
  }
  const res = await getPool().query('DELETE FROM rag_chunks WHERE source_name = $1', [name]);
  return { removed: res.rowCount || 0 };
}

async function removeChunk(id) {
  await ensureReady();
  const s = String(id ?? '').trim();
  if (!/^\d+$/.test(s)) {
    const err = new Error(`Invalid chunk id "${id}"`);
    err.status = 400;
    throw err;
  }
  const numId = Number(s);
  if (mode === 'local') {
    const before = localChunks.length;
    localChunks = localChunks.filter((c) => c.id !== numId);
    saveLocal();
    return { removed: before - localChunks.length };
  }
  const res = await getPool().query('DELETE FROM rag_chunks WHERE id = $1', [numId]);
  return { removed: res.rowCount || 0 };
}

async function clearDocs() {
  await ensureReady();
  if (mode === 'local') {
    localChunks = [];
    nextLocalId = 1;
    saveLocal();
    return;
  }
  await getPool().query('TRUNCATE rag_chunks');
}

function getStatus() {
  return {
    mode,
    connected: mode === 'postgres',
    embedDim: RAG_EMBED_DIM,
    rrfK: RRF_K,
    candidatePool: CANDIDATE_POOL,
    error: lastError,
  };
}

async function close() {
  if (pool) {
    await pool.end().catch(() => {});
    pool = null;
  }
}

module.exports = {
  ensureSchema,
  chunkText,
  fuse,
  buildLexicalTsQuery,
  bm25Search,
  ingest,
  retrieve,
  listDocs,
  listSources,
  removeBySource,
  removeChunk,
  clearDocs,
  getStatus,
  close,
};
