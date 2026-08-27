// Postgres-backed hybrid RAG store: pgvector for semantic search, native full-text
// search (tsvector/ts_rank_cd) for lexical/BM25-style search, fused with Reciprocal
// Rank Fusion (RRF) in JS. Replaces the old in-memory lib/ragStore.js -- Postgres is
// now a hard dependency (see README for `npm run docker:up`).

const { Pool } = require('pg');
const providers = require('../providers');

const RAG_EMBED_DIM = parseInt(process.env.RAG_EMBED_DIM || '1536', 10);
const CANDIDATE_POOL = parseInt(process.env.RAG_HYBRID_CANDIDATE_POOL || '20', 10);
const RRF_K = parseInt(process.env.RRF_K || '60', 10);

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function ensureSchema() {
  await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
  await pool.query(`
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
  // Added after the initial schema -- IF NOT EXISTS so it's safe to re-run
  // against a table that already has rows from before chunking strategy was
  // configurable (those rows just get NULLs for these columns).
  await pool.query("ALTER TABLE rag_chunks ADD COLUMN IF NOT EXISTS chunk_strategy text DEFAULT 'fixed'");
  await pool.query('ALTER TABLE rag_chunks ADD COLUMN IF NOT EXISTS chunk_size int');
  await pool.query('ALTER TABLE rag_chunks ADD COLUMN IF NOT EXISTS chunk_overlap int');
  await pool.query('CREATE INDEX IF NOT EXISTS rag_chunks_embedding_hnsw ON rag_chunks USING hnsw (embedding vector_cosine_ops)');
  await pool.query('CREATE INDEX IF NOT EXISTS rag_chunks_tsv_gin ON rag_chunks USING GIN (tsv)');
}

// --- Chunking strategies -----------------------------------------------
// 'fixed': naive fixed-size sliding window over raw characters -- simple,
//   deterministic, but can (and does) cut sentences mid-word at chunk edges.
// 'recursive': tries to respect natural text structure -- splits on
//   paragraph breaks first, then single newlines, then sentence-ending
//   punctuation, only falling back to a hard character split for a run of
//   text with none of those (mirrors the widely-used "recursive character
//   text splitter" pattern), then greedily packs the resulting pieces back
//   up to ~chunkSize with an approximate character-based overlap.

function chunkTextFixed(text, chunkSize, overlap) {
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length);
    chunks.push(text.slice(start, end));
    if (end === text.length) break;
    start = end - overlap;
  }
  return chunks;
}

function splitKeepingDelimiter(text, regex) {
  const parts = [];
  let lastIndex = 0;
  let match;
  const re = new RegExp(regex, 'g');
  while ((match = re.exec(text))) {
    const end = match.index + match[0].length;
    parts.push(text.slice(lastIndex, end));
    lastIndex = end;
  }
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts.filter((p) => p.length > 0);
}

function recursiveSplit(text, chunkSize) {
  if (text.length <= chunkSize) return [text];
  let pieces = text.split(/\n\s*\n/).filter(Boolean);
  if (pieces.length <= 1) pieces = text.split(/\n/).filter(Boolean);
  if (pieces.length <= 1) pieces = splitKeepingDelimiter(text, /[.!?]+\s+/);
  if (pieces.length <= 1) return chunkTextFixed(text, chunkSize, 0); // no natural boundary found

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
      chunks.push(current.trim());
      current = current.slice(Math.max(0, current.length - overlap)) + piece;
    } else {
      current += piece;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

function chunkText(text, { chunkSize = 500, overlap = 80, strategy = 'fixed' } = {}) {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (strategy === 'recursive') {
    return packWithOverlap(recursiveSplit(clean, chunkSize), chunkSize, overlap);
  }
  return chunkTextFixed(clean, chunkSize, overlap);
}

function toVectorLiteral(embedding) {
  return `[${embedding.join(',')}]`;
}

// Ingests raw text: chunk -> embed -> store in Postgres. Reports progress via onEvent.
async function ingest({ text, sourceName, embedProvider, embedModel, embedConfig, chunkSize = 500, overlap = 80, strategy = 'fixed' }, onEvent = () => {}) {
  const chunks = chunkText(text, { chunkSize, overlap, strategy });
  onEvent({ type: 'rag_chunked', sourceName, chunkCount: chunks.length, strategy, chunkSize, overlap });

  const embeddings = await providers.embed(embedProvider, { model: embedModel, texts: chunks, config: embedConfig });
  onEvent({ type: 'rag_embedded', sourceName, chunkCount: chunks.length, provider: embedProvider, model: embedModel });

  if (embeddings[0] && embeddings[0].length !== RAG_EMBED_DIM) {
    throw new Error(
      `Embedding dim ${embeddings[0].length} from ${embedProvider}/${embedModel} does not match ` +
      `RAG_EMBED_DIM=${RAG_EMBED_DIM} -- either set RAG_EMBED_DIM=${embeddings[0].length} and ` +
      `\`TRUNCATE rag_chunks\` (then restart), or pick an embed provider/model that produces ${RAG_EMBED_DIM}-dim vectors.`
    );
  }

  const added = [];
  for (let i = 0; i < chunks.length; i++) {
    const res = await pool.query(
      `INSERT INTO rag_chunks (source_name, chunk_index, text, embedding, chunk_strategy, chunk_size, chunk_overlap)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [sourceName, i, chunks[i], toVectorLiteral(embeddings[i]), strategy, chunkSize, overlap]
    );
    added.push({ id: res.rows[0].id, text: chunks[i], metadata: { sourceName, chunkIndex: i, strategy, chunkSize, overlap } });
  }

  const countRes = await pool.query('SELECT COUNT(*)::int AS n FROM rag_chunks');
  onEvent({ type: 'rag_stored', sourceName, totalDocs: countRes.rows[0].n });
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

async function retrieve({ query, topK = 3, embedProvider, embedModel, embedConfig }, onEvent = () => {}) {
  const countRes = await pool.query('SELECT COUNT(*)::int AS n FROM rag_chunks');
  if (countRes.rows[0].n === 0) {
    const empty = { semantic: [], lexical: [], fused: [] };
    onEvent({ type: 'rag_retrieval', query, ...empty, note: 'No documents ingested yet.' });
    return empty;
  }

  const [queryEmbedding] = await providers.embed(embedProvider, { model: embedModel, texts: [query], config: embedConfig });
  const pool_ = Math.max(topK, CANDIDATE_POOL);

  const semanticRes = await pool.query(
    `SELECT id, source_name, chunk_index, text, 1 - (embedding <=> $1::vector) AS score
     FROM rag_chunks ORDER BY embedding <=> $1::vector LIMIT $2`,
    [toVectorLiteral(queryEmbedding), pool_]
  );

  const lexicalRes = await pool.query(
    `SELECT id, source_name, chunk_index, text, ts_rank_cd(tsv, plainto_tsquery('simple', $1)) AS score
     FROM rag_chunks WHERE tsv @@ plainto_tsquery('simple', $1)
     ORDER BY score DESC LIMIT $2`,
    [query, pool_]
  );

  const semantic = semanticRes.rows.map(rowToDoc).slice(0, topK);
  const lexical = lexicalRes.rows.map(rowToDoc).slice(0, topK);
  const fused = fuse(semanticRes.rows.map(rowToDoc), lexicalRes.rows.map(rowToDoc), topK);

  onEvent({ type: 'rag_retrieval', query, semantic, lexical, fused });
  return { semantic, lexical, fused };
}

async function listDocs() {
  const res = await pool.query('SELECT id, source_name, chunk_index, text, chunk_strategy, chunk_size, chunk_overlap FROM rag_chunks ORDER BY id');
  return res.rows.map((r) => ({
    id: r.id,
    text: r.text,
    metadata: { sourceName: r.source_name, chunkIndex: r.chunk_index, strategy: r.chunk_strategy, chunkSize: r.chunk_size, overlap: r.chunk_overlap },
  }));
}

async function clearDocs() {
  await pool.query('TRUNCATE rag_chunks');
}

module.exports = { ensureSchema, chunkText, fuse, ingest, retrieve, listDocs, clearDocs };
