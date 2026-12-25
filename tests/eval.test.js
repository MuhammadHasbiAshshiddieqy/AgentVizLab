const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const providers = require('../providers');
const evalLib = require('../lib/eval');
const reranker = require('../lib/reranker');

const realChat = providers.chat;
afterEach(() => { providers.chat = realChat; });

test('extractJsonObject handles fenced JSON, prose wrappers, and nested braces', () => {
  assert.deepEqual(
    evalLib.extractJsonObject('Here is the score:\n```json\n{"helpfulness": 4, "meta": {"ok": true}}\n```\nThanks!'),
    { helpfulness: 4, meta: { ok: true } }
  );
  assert.equal(evalLib.extractJsonObject('no json here'), null);
});

test('llmJudge clamps scores to 1..5 and parses fenced JSON', async () => {
  providers.chat = async () => ({
    content: '```json\n{"helpfulness": 9, "groundedness": 0, "notes": "clamped"}\n```',
    toolCalls: [],
    usage: {},
  });
  const res = await evalLib.llmJudge({
    judgeProvider: 'openai', judgeModel: 'gpt-4o-mini',
    userInput: 'q', finalResponse: 'a', retrievedContext: [{ text: 'ctx' }],
  });
  assert.equal(res.helpfulness, 5);
  assert.equal(res.groundedness, 1);
  assert.equal(res.notes, 'clamped');
});

test('reranker reorders candidates, clamps scores, and falls back on error', async () => {
  const candidates = [{ id: 1, text: 'irrelevant', score: 0.9 }, { id: 2, text: 'exact match', score: 0.5 }];
  providers.chat = async () => ({
    content: '{"scores":[{"index":0,"score":-2},{"index":1,"score":15}]}',
    toolCalls: [],
    usage: {},
  });
  const ranked = await reranker.rerank({ query: 'q', candidates, chatProvider: 'openai', chatModel: 'm', topK: 2 });
  assert.equal(ranked[0].id, 2);
  assert.equal(ranked[0].score, 1);
  assert.equal(ranked[1].score, 0);

  providers.chat = async () => { throw new Error('provider down'); };
  const fallback = await reranker.rerank({ query: 'q', candidates, chatProvider: 'openai', chatModel: 'm', topK: 1 });
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].id, 1);
});

test('ragas_eval.py handles empty contexts with strict JSON', () => {
  const scriptPath = path.join(__dirname, '..', 'scripts', 'ragas_eval.py');
  const proc = spawnSync('python3', [scriptPath], {
    input: JSON.stringify({ question: 'q', contexts: [], answer: 'a' }),
    encoding: 'utf8',
  });
  assert.equal(proc.status, 0);
  const parsed = JSON.parse(proc.stdout.trim());
  assert.equal(parsed.faithfulness, null);
  assert.match(parsed.detail.note, /No retrieved context/);
});
