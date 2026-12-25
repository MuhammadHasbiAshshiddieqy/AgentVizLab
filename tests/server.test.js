const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentviz-server-test-'));
process.env.AGENTVIZ_DATA_DIR = tmpDir;
process.env.DATABASE_URL = 'postgres://invalid:invalid@127.0.0.1:1/nope';
process.env.REDIS_URL = 'redis://127.0.0.1:1';

const { createApp, initServices } = require('../server');
const ragStore = require('../lib/ragStorePg');
const goldenSet = require('../lib/goldenSet');
const semanticCache = require('../lib/semanticCache');

let server;
let baseUrl;

before(async () => {
  await initServices();
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await Promise.all([ragStore.close(), goldenSet.close(), semanticCache.close()]);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('GET /api/health and /api/meta report fallback modes cleanly', async () => {
  const h = await (await fetch(`${baseUrl}/api/health`)).json();
  assert.equal(h.ok, true);
  assert.equal(h.storage.mode, 'local');
  assert.equal(h.golden.mode, 'local');
  assert.equal(h.cache.mode, 'memory');

  const m = await (await fetch(`${baseUrl}/api/meta`)).json();
  assert.ok(Array.isArray(m.providers));
  assert.ok(Array.isArray(m.tools));
  assert.ok(Array.isArray(m.ragSources));
});

test('tools CRUD + dry-run test endpoint', async () => {
  const addRes = await fetch(`${baseUrl}/api/tools`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'triple', description: 'x3', parameters: {}, code: '({ n }) => n * 3' }),
  });
  assert.equal(addRes.status, 201);

  const testRes = await (await fetch(`${baseUrl}/api/tools/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'triple', args: { n: 9 } }),
  })).json();
  assert.equal(testRes.ok, true);
  assert.equal(testRes.result, 27);

  const updRes = await fetch(`${baseUrl}/api/tools/triple`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: '({ n }) => n * 4' }),
  });
  assert.equal(updRes.status, 200);

  const delDefault = await fetch(`${baseUrl}/api/tools/getWeather`, { method: 'DELETE' });
  assert.equal(delDefault.status, 400);

  const delCustom = await fetch(`${baseUrl}/api/tools/triple`, { method: 'DELETE' });
  assert.equal(delCustom.status, 200);
});

test('golden set CRUD validates IDs cleanly', async () => {
  const bad = await fetch(`${baseUrl}/api/golden/not-a-number`, { method: 'DELETE' });
  assert.equal(bad.status, 400);

  const createRes = await fetch(`${baseUrl}/api/golden`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'Q1', referenceAnswer: 'A1' }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();

  const updRes = await (await fetch(`${baseUrl}/api/golden/${created.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ referenceAnswer: 'A1-updated', notes: 'edited' }),
  })).json();
  assert.equal(updRes.referenceAnswer, 'A1-updated');

  const delRes = await fetch(`${baseUrl}/api/golden/${created.id}`, { method: 'DELETE' });
  assert.equal(delRes.status, 200);
});

test('cache stats, clear, session reset, and turn validation endpoints work', async () => {
  const stats = await (await fetch(`${baseUrl}/api/cache/stats`)).json();
  assert.equal(stats.mode, 'memory');

  const cleared = await fetch(`${baseUrl}/api/cache`, { method: 'DELETE' });
  assert.equal(cleared.status, 200);

  const reset = await fetch(`${baseUrl}/api/session/reset`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'default' }),
  });
  assert.equal(reset.status, 200);

  const badTurn = await fetch(`${baseUrl}/api/agent/turn`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userInput: '' }),
  });
  assert.equal(badTurn.status, 400);
});

test('POST /api/agent/turn and /api/rag/ingest stream full NDJSON without premature abort', async () => {
  const providers = require('../providers');
  const realChat = providers.chat;
  const realEmbed = providers.embed;
  providers.chat = async () => ({ content: 'streamed hello', toolCalls: [], usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 } });
  providers.embed = async (_p, { texts }) => texts.map(() => [0.5, 0.5, 0.5, 0.5]);

  try {
    const ingestRes = await fetch(`${baseUrl}/api/rag/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Streaming ingest test document.', sourceName: 'stream-doc', embedProvider: 'ollama', embedModel: 'm' }),
    });
    assert.equal(ingestRes.status, 200);
    const ingestEvents = (await ingestRes.text()).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(ingestEvents.some((e) => e.type === 'rag_ingest_complete'));

    const turnRes = await fetch(`${baseUrl}/api/agent/turn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userInput: 'hi', chatProvider: 'openai', chatModel: 'gpt-4o-mini', useRag: true, embedProvider: 'ollama', embedModel: 'm', runEval: false }),
    });
    assert.equal(turnRes.status, 200);
    const turnEvents = (await turnRes.text()).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(turnEvents.some((e) => e.type === 'rag_retrieval'));
    assert.ok(turnEvents.some((e) => e.type === 'turn_complete' && e.finalContent === 'streamed hello'));
    assert.equal(turnEvents.some((e) => e.type === 'turn_cancelled'), false);

    // Clean up ingested source via granular endpoint
    const delSrc = await fetch(`${baseUrl}/api/rag/docs/source/stream-doc`, { method: 'DELETE' });
    assert.equal(delSrc.status, 200);
  } finally {
    providers.chat = realChat;
    providers.embed = realEmbed;
  }
});
