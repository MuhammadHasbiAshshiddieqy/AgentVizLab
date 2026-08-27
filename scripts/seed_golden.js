// Seeds a small sample golden set for testing RAG + RAGAS evaluation
// end-to-end: golden Q&A pairs about AgentVizLab's own hybrid-retrieval
// design (so answers are checkable against the README), each carrying its
// source doc text/name. The doc is NOT ingested here -- clicking "Use" on an
// entry in the UI ingests its source on demand (skipped if a doc with that
// sourceName is already present), so the golden set stays the single source
// of truth instead of drifting out of sync with whatever's in rag_chunks.
//
// Usage: node scripts/seed_golden.js  (or `npm run seed:golden`)

require('dotenv').config();
const ragStore = require('../lib/ragStorePg');
const goldenSet = require('../lib/goldenSet');

const SOURCE_NAME = 'agentviz-hybrid-rag-overview';

const SOURCE_TEXT = `
AgentVizLab implements hybrid retrieval for its RAG pipeline: it combines
semantic search (pgvector cosine similarity over embeddings) with lexical
search (Postgres full-text search using ts_rank_cd, a BM25-style ranking).
The two ranked lists are fused with Reciprocal Rank Fusion (RRF), where each
document's score is the sum of 1/(k + rank + 1) across the lists it appears
in, using a configurable constant k (RRF_K, default 60).

Documents are split into chunks before embedding. Two chunking strategies are
supported: "fixed", a naive fixed-size sliding window over raw characters,
and "recursive", which first tries to split on paragraph breaks, then single
newlines, then sentence-ending punctuation, only falling back to a hard
character split when no natural boundary exists -- so it tends to avoid
cutting sentences mid-word the way the fixed strategy can.

An optional reranker step can re-score the hybrid-retrieved candidates with
an LLM call before they're used as context, trading extra latency for
(hopefully) better precision on the top-K results actually shown to the
model.
`.trim();

const GOLDEN_ENTRIES = [
  {
    question: 'Bagaimana AgentVizLab menggabungkan hasil pencarian semantik dan leksikal?',
    referenceAnswer:
      'AgentVizLab menggabungkan hasil pencarian semantik (pgvector cosine similarity) dan leksikal (Postgres full-text search dengan ts_rank_cd) menggunakan Reciprocal Rank Fusion (RRF), di mana skor tiap dokumen adalah jumlah dari 1/(k + rank + 1) pada tiap daftar tempat dokumen itu muncul.',
    notes: 'seed: RRF fusion',
  },
  {
    question: 'Apa perbedaan strategi chunking "fixed" dan "recursive"?',
    referenceAnswer:
      '"fixed" adalah sliding window berukuran tetap atas karakter mentah dan bisa memotong kalimat di tengah kata. "recursive" mencoba memecah berdasarkan batas alami teks terlebih dahulu -- jeda paragraf, lalu baris baru, lalu tanda baca akhir kalimat -- dan baru jatuh ke pemotongan karakter keras kalau tidak ada batas alami, sehingga lebih jarang memotong kalimat di tengah.',
    notes: 'seed: chunking strategies',
  },
  {
    question: 'Apa fungsi konstanta k pada Reciprocal Rank Fusion di AgentVizLab, dan berapa nilai defaultnya?',
    referenceAnswer:
      'Konstanta k (RRF_K) meredam pengaruh peringkat rendah pada skor fusi -- tiap dokumen mendapat skor 1/(k + rank + 1) dari tiap daftar tempat ia muncul. Nilai defaultnya adalah 60.',
    notes: 'seed: RRF constant',
  },
  {
    question: 'Apa yang dilakukan langkah reranker opsional pada pipeline RAG AgentVizLab?',
    referenceAnswer:
      'Reranker opsional menggunakan panggilan LLM untuk menilai ulang kandidat hasil hybrid retrieval sebelum dipakai sebagai context, dengan tradeoff latensi tambahan demi presisi yang lebih baik pada top-K hasil yang benar-benar ditampilkan ke model.',
    notes: 'seed: reranker',
  },
].map((e) => ({ ...e, sourceName: SOURCE_NAME, sourceText: SOURCE_TEXT }));

async function main() {
  await Promise.all([ragStore.ensureSchema(), goldenSet.ensureSchema()]);

  console.log('Adding golden Q&A pairs (source doc attached, not yet ingested)...');
  for (const entry of GOLDEN_ENTRIES) {
    const saved = await goldenSet.add(entry);
    console.log(`  -> [${saved.id}] ${saved.question}`);
  }

  console.log(
    '\nDone. In the UI, open the Golden Set panel and click "Use" on any entry -- ' +
    'it ingests the source doc automatically (via whatever embedding provider is ' +
    'selected) if it is not already in the RAG store, then runs the question.'
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('Seed failed:', err.message);
  process.exit(1);
});
