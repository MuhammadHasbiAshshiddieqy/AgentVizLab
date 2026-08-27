// Golden set: a small persisted collection of {question, referenceAnswer}
// pairs for repeatable RAG evaluation -- e.g. re-testing the same questions
// across different chunking strategies / topK / reranker settings and
// comparing RAGAS scores. Same Postgres instance as rag_chunks, separate
// table since it's a distinct concern (test cases, not retrievable content).

const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function ensureSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS golden_set (
      id serial PRIMARY KEY,
      question text NOT NULL,
      reference_answer text NOT NULL,
      notes text,
      created_at timestamptz DEFAULT now()
    )
  `);
  // Added later -- optional source doc so "Use" in the UI can (re-)ingest the
  // context this entry was written against instead of assuming it's already there.
  await pool.query('ALTER TABLE golden_set ADD COLUMN IF NOT EXISTS source_name text');
  await pool.query('ALTER TABLE golden_set ADD COLUMN IF NOT EXISTS source_text text');
}

function rowToEntry(r) {
  return {
    id: r.id,
    question: r.question,
    referenceAnswer: r.reference_answer,
    notes: r.notes,
    sourceName: r.source_name,
    sourceText: r.source_text,
    createdAt: r.created_at,
  };
}

async function list() {
  const res = await pool.query('SELECT id, question, reference_answer, notes, source_name, source_text, created_at FROM golden_set ORDER BY id DESC');
  return res.rows.map(rowToEntry);
}

async function add({ question, referenceAnswer, notes, sourceName, sourceText }) {
  if (!question || !question.trim()) throw new Error('question is required');
  if (!referenceAnswer || !referenceAnswer.trim()) throw new Error('referenceAnswer is required');
  const res = await pool.query(
    `INSERT INTO golden_set (question, reference_answer, notes, source_name, source_text)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, question, reference_answer, notes, source_name, source_text, created_at`,
    [question.trim(), referenceAnswer.trim(), notes || null, sourceName || null, sourceText || null]
  );
  return rowToEntry(res.rows[0]);
}

async function remove(id) {
  await pool.query('DELETE FROM golden_set WHERE id = $1', [id]);
}

module.exports = { ensureSchema, list, add, remove };
