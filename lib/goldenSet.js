// Golden set: a small persisted collection of {question, referenceAnswer}
// pairs for repeatable RAG evaluation. Uses Postgres when available and falls
// back gracefully to a local JSON file (unless STRICT_DB=true).

const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

let pool = null;
let mode = 'uninitialized'; // 'uninitialized' | 'postgres' | 'local'
let lastError = null;
let localEntries = [];
let nextLocalId = 1;

function dataFilePath() {
  const dir = process.env.AGENTVIZ_DATA_DIR || path.join(process.cwd(), '.agentviz-data');
  return path.join(dir, 'golden_set.json');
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
      if (Array.isArray(parsed.entries)) {
        localEntries = parsed.entries;
        nextLocalId = Math.max(1, ...localEntries.map((e) => (Number(e.id) || 0) + 1));
      }
    }
  } catch {
    localEntries = [];
    nextLocalId = 1;
  }
}

function saveLocal() {
  try {
    const file = dataFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ entries: localEntries }, null, 2));
  } catch {
    // Non-fatal in read-only environments.
  }
}

function parseId(id) {
  const s = String(id ?? '').trim();
  if (!/^\d+$/.test(s)) {
    const err = new Error(`Invalid golden entry id "${id}"`);
    err.status = 400;
    throw err;
  }
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) {
    const err = new Error(`Invalid golden entry id "${id}"`);
    err.status = 400;
    throw err;
  }
  return n;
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

async function ensureSchema() {
  try {
    const p = getPool();
    await p.query(`
      CREATE TABLE IF NOT EXISTS golden_set (
        id serial PRIMARY KEY,
        question text NOT NULL,
        reference_answer text NOT NULL,
        notes text,
        created_at timestamptz DEFAULT now()
      )
    `);
    await p.query('ALTER TABLE golden_set ADD COLUMN IF NOT EXISTS source_name text');
    await p.query('ALTER TABLE golden_set ADD COLUMN IF NOT EXISTS source_text text');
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
  }
  return getStatus();
}

async function ensureReady() {
  if (mode === 'uninitialized') await ensureSchema();
}

async function list() {
  await ensureReady();
  if (mode === 'local') {
    return [...localEntries].sort((a, b) => b.id - a.id);
  }
  const res = await getPool().query(
    'SELECT id, question, reference_answer, notes, source_name, source_text, created_at FROM golden_set ORDER BY id DESC'
  );
  return res.rows.map(rowToEntry);
}

async function add({ question, referenceAnswer, notes, sourceName, sourceText } = {}) {
  if (!question || !String(question).trim()) {
    const err = new Error('question is required');
    err.status = 400;
    throw err;
  }
  if (!referenceAnswer || !String(referenceAnswer).trim()) {
    const err = new Error('referenceAnswer is required');
    err.status = 400;
    throw err;
  }
  await ensureReady();

  const cleanQ = String(question).trim();
  const cleanRef = String(referenceAnswer).trim();
  const cleanNotes = notes != null && String(notes).trim() ? String(notes).trim() : null;
  const cleanSourceName = sourceName != null && String(sourceName).trim() ? String(sourceName).trim() : null;
  const cleanSourceText = sourceText != null && String(sourceText).trim() ? String(sourceText) : null;

  if (mode === 'local') {
    const entry = {
      id: nextLocalId++,
      question: cleanQ,
      referenceAnswer: cleanRef,
      notes: cleanNotes,
      sourceName: cleanSourceName,
      sourceText: cleanSourceText,
      createdAt: new Date().toISOString(),
    };
    localEntries.push(entry);
    saveLocal();
    return entry;
  }

  const res = await getPool().query(
    `INSERT INTO golden_set (question, reference_answer, notes, source_name, source_text)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, question, reference_answer, notes, source_name, source_text, created_at`,
    [cleanQ, cleanRef, cleanNotes, cleanSourceName, cleanSourceText]
  );
  return rowToEntry(res.rows[0]);
}

async function update(id, fields = {}) {
  const numericId = parseId(id);
  await ensureReady();

  if (fields.question !== undefined && !String(fields.question).trim()) {
    const err = new Error('question cannot be empty');
    err.status = 400;
    throw err;
  }
  if (fields.referenceAnswer !== undefined && !String(fields.referenceAnswer).trim()) {
    const err = new Error('referenceAnswer cannot be empty');
    err.status = 400;
    throw err;
  }

  if (mode === 'local') {
    const idx = localEntries.findIndex((e) => e.id === numericId);
    if (idx === -1) {
      const err = new Error(`Golden entry ${numericId} not found`);
      err.status = 404;
      throw err;
    }
    const cur = localEntries[idx];
    const next = {
      ...cur,
      question: fields.question !== undefined ? String(fields.question).trim() : cur.question,
      referenceAnswer: fields.referenceAnswer !== undefined ? String(fields.referenceAnswer).trim() : cur.referenceAnswer,
      notes: fields.notes !== undefined ? (fields.notes && String(fields.notes).trim() ? String(fields.notes).trim() : null) : cur.notes,
      sourceName: fields.sourceName !== undefined ? (fields.sourceName && String(fields.sourceName).trim() ? String(fields.sourceName).trim() : null) : cur.sourceName,
      sourceText: fields.sourceText !== undefined ? (fields.sourceText && String(fields.sourceText).trim() ? String(fields.sourceText) : null) : cur.sourceText,
    };
    localEntries[idx] = next;
    saveLocal();
    return next;
  }

  const existing = await getPool().query(
    'SELECT id, question, reference_answer, notes, source_name, source_text, created_at FROM golden_set WHERE id = $1',
    [numericId]
  );
  if (!existing.rows.length) {
    const err = new Error(`Golden entry ${numericId} not found`);
    err.status = 404;
    throw err;
  }
  const cur = existing.rows[0];
  const res = await getPool().query(
    `UPDATE golden_set
     SET question = $2, reference_answer = $3, notes = $4, source_name = $5, source_text = $6
     WHERE id = $1
     RETURNING id, question, reference_answer, notes, source_name, source_text, created_at`,
    [
      numericId,
      fields.question !== undefined ? String(fields.question).trim() : cur.question,
      fields.referenceAnswer !== undefined ? String(fields.referenceAnswer).trim() : cur.reference_answer,
      fields.notes !== undefined ? (fields.notes && String(fields.notes).trim() ? String(fields.notes).trim() : null) : cur.notes,
      fields.sourceName !== undefined ? (fields.sourceName && String(fields.sourceName).trim() ? String(fields.sourceName).trim() : null) : cur.source_name,
      fields.sourceText !== undefined ? (fields.sourceText && String(fields.sourceText).trim() ? String(fields.sourceText) : null) : cur.source_text,
    ]
  );
  return rowToEntry(res.rows[0]);
}

async function remove(id) {
  const numericId = parseId(id);
  await ensureReady();
  if (mode === 'local') {
    localEntries = localEntries.filter((e) => e.id !== numericId);
    saveLocal();
    return;
  }
  await getPool().query('DELETE FROM golden_set WHERE id = $1', [numericId]);
}

function getStatus() {
  return {
    mode,
    connected: mode === 'postgres',
    error: lastError,
  };
}

async function close() {
  if (pool) {
    await pool.end().catch(() => {});
    pool = null;
  }
}

module.exports = { ensureSchema, list, add, update, remove, parseId, getStatus, close };
