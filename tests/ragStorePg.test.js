const { test, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentviz-rag-test-'));
process.env.AGENTVIZ_DATA_DIR = tmpDir;
process.env.DATABASE_URL = 'postgres://invalid:invalid@127.0.0.1:1/nope';

const providers = require('../providers');
const ragStore = require('../lib/ragStorePg');
const { chunkText, fuse, buildLexicalTsQuery, bm25Search } = ragStore;

const realEmbed = providers.embed;
afterEach(() => { providers.embed = realEmbed; });
after(async () => {
  await ragStore.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('chunkText fixed can cut mid-word at the chunk boundary', () => {
  const chunks = chunkText('abcdefghij', { chunkSize: 4, overlap: 1, strategy: 'fixed' });
  assert.deepEqual(chunks, ['abcd', 'defg', 'ghij']);
});

test('chunkText clamps overlap >= chunkSize instead of infinite looping', () => {
  const chunks = chunkText('abcdefghij', { chunkSize: 4, overlap: 10, strategy: 'fixed' });
  assert.ok(chunks.length > 0);
  const rec = chunkText('First sentence. Second sentence.', { chunkSize: 10, overlap: 99, strategy: 'recursive' });
  assert.ok(rec.length > 0);
});

test('chunkText returns [] for empty or whitespace text', () => {
  assert.deepEqual(chunkText('   \n\t  '), []);
});

test('chunkText recursive splits on paragraph breaks instead of mid-word', () => {
  const text = 'First paragraph is here.\n\nSecond paragraph is here.';
  const chunks = chunkText(text, { chunkSize: 30, overlap: 0, strategy: 'recursive' });
  assert.deepEqual(chunks, ['First paragraph is here.', 'Second paragraph is here.']);
});

test('chunkText recursive falls back to a hard split when no natural boundary exists', () => {
  const text = 'x'.repeat(50);
  const chunks = chunkText(text, { chunkSize: 20, overlap: 0, strategy: 'recursive' });
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join('').length, 50);
});

test('fuse: a document in both semantic and lexical results outranks one in only one list', () => {
  const semantic = [{ id: 1, text: 'a' }, { id: 2, text: 'b' }];
  const lexical = [{ id: 2, text: 'b' }, { id: 3, text: 'c' }];
  const fused = fuse(semantic, lexical, 3);
  assert.equal(fused[0].id, 2);
  assert.equal(fused.length, 3);
});

test('buildLexicalTsQuery builds safe OR tsquery stripping stopwords and punctuation', () => {
  const q = buildLexicalTsQuery('What is the Reciprocal Rank Fusion? (RRF)!');
  assert.ok(q.includes(' | '));
  assert.ok(q.includes('reciprocal'));
  assert.ok(q.includes('rrf'));
  assert.equal(q.includes('?'), false);
  assert.equal(q.includes('('), false);
});

test('bm25Search ranks documents containing rare query terms higher', () => {
  const docs = [
    { id: 1, source_name: 'a', chunk_index: 0, text: 'Cats and dogs play outside.' },
    { id: 2, source_name: 'b', chunk_index: 0, text: 'Reciprocal Rank Fusion merges pgvector and BM25 scores.' },
  ];
  const res = bm25Search('How does Reciprocal Fusion work?', docs, 5);
  assert.equal(res[0].id, 2);
});

test('local fallback store supports ingest, embedding preview, hybrid retrieve, sources, and delete', async () => {
  providers.embed = async (_prov, { texts }) =>
    texts.map((t) => (t.toLowerCase().includes('rrf') ? [1, 0, 0, 0] : [0, 1, 0, 0]));

  const events = [];
  const status = await ragStore.ensureSchema();
  assert.equal(status.mode, 'local');

  await ragStore.clearDocs();
  await ragStore.ingest(
    { text: 'RRF fuses semantic and lexical results.\n\nCats love naps.', sourceName: 'doc-a', embedProvider: 'ollama', embedModel: 'm', chunkSize: 40, overlap: 0, strategy: 'recursive' },
    (e) => events.push(e)
  );
  const embeddedEvt = events.find((e) => e.type === 'rag_embedded');
  assert.equal(embeddedEvt.dimensions, 4);
  assert.equal(embeddedEvt.embeddingPreview.length, 4);
  assert.equal(embeddedEvt.norm, 1);

  const retrieval = await ragStore.retrieve({ query: 'RRF fusion', topK: 2, embedProvider: 'ollama', embedModel: 'm' });
  assert.ok(retrieval.fused.length > 0);
  assert.match(retrieval.fused[0].text, /RRF/);

  const sources = await ragStore.listSources();
  assert.equal(sources.length, 1);
  assert.equal(sources[0].sourceName, 'doc-a');

  await ragStore.removeBySource('doc-a');
  assert.equal((await ragStore.listDocs()).length, 0);
});
