const { test, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentviz-loop-test-'));
process.env.AGENTVIZ_DATA_DIR = tmpDir;
process.env.DATABASE_URL = 'postgres://invalid:invalid@127.0.0.1:1/nope';
process.env.REDIS_URL = 'redis://127.0.0.1:1';

const providers = require('../providers');
const ragStore = require('../lib/ragStorePg');
const semanticCache = require('../lib/semanticCache');
const evalLib = require('../lib/eval');
const tools = require('../lib/tools');
const { runTurn } = require('../lib/agentLoop');
const { resolveApproval } = require('../lib/pendingApprovals');

const realChat = providers.chat;
const realEmbed = providers.embed;
const realJudge = evalLib.llmJudge;
const realRagas = evalLib.ragasEval;

afterEach(() => {
  providers.chat = realChat;
  providers.embed = realEmbed;
  evalLib.llmJudge = realJudge;
  evalLib.ragasEval = realRagas;
  delete process.env.EVAL_JUDGE_PROVIDER;
  delete process.env.EVAL_JUDGE_MODEL;
});

after(async () => {
  tools.removeCustomTool('returnsUndef');
  await Promise.all([ragStore.close(), semanticCache.close()]);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('enabledTools: [] explicitly disables all tools', async () => {
  let seenTools = null;
  providers.chat = async (_p, opts) => {
    seenTools = opts.tools;
    return { content: 'no tools', toolCalls: [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
  };

  const events = [];
  await runTurn({ userInput: 'hi', chatProvider: 'openai', chatModel: 'gpt-4o-mini', enabledTools: [], runEval: false }, (e) => events.push(e));
  assert.deepEqual(seenTools, []);
});

test('autoApprove handles undefined tool return values and hits max_rounds_reached', async () => {
  tools.addCustomTool({ name: 'returnsUndef', description: 'void', parameters: {}, code: 'const x = 1;' });
  providers.chat = async () => ({
    content: '',
    toolCalls: [{ id: 'tc1', name: 'returnsUndef', args: {} }],
    usage: { promptTokens: 2, completionTokens: 2, totalTokens: 4 },
  });

  const events = [];
  await runTurn(
    { userInput: 'loop', chatProvider: 'openai', chatModel: 'gpt-4o-mini', enabledTools: ['returnsUndef'], autoApprove: true, maxRounds: 2, runEval: false },
    (e) => events.push(e)
  );
  const toolRes = events.find((e) => e.type === 'tool_result');
  assert.equal(toolRes.result, null);
  assert.ok(events.some((e) => e.type === 'max_rounds_reached' && e.maxRounds === 2));
});

test('manual approval pause resolves when approve is called, and abort cancels cleanly', async () => {
  let step = 0;
  providers.chat = async () => {
    step += 1;
    if (step === 1) {
      return { content: '', toolCalls: [{ id: 'tc1', name: 'getCurrentLocation', args: {} }], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
    }
    return { content: 'done!', toolCalls: [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
  };

  const events = [];
  await runTurn(
    { userInput: 'where?', chatProvider: 'openai', chatModel: 'gpt-4o-mini', autoApprove: false, runEval: false },
    (e) => {
      events.push(e);
      if (e.type === 'tool_call_pending') {
        setTimeout(() => resolveApproval(e.approvalId, { approved: true }), 10);
      }
    }
  );
  assert.ok(events.some((e) => e.type === 'tool_call_decided' && e.approved === true));
  assert.ok(events.some((e) => e.type === 'turn_complete' && e.finalContent === 'done!'));

  // Abort while awaiting approval
  step = 0;
  const ac = new AbortController();
  await assert.rejects(
    () => runTurn(
      { userInput: 'cancel me', chatProvider: 'openai', chatModel: 'gpt-4o-mini', autoApprove: false, runEval: false, signal: ac.signal },
      (e) => {
        if (e.type === 'tool_call_pending') setTimeout(() => ac.abort(), 10);
      }
    ),
    (err) => err.name === 'AbortError'
  );
});

test('semantic cache hit skips LLM and records 0 actual tokens with savedUsage', async () => {
  await semanticCache.init();
  await semanticCache.clear();

  let chatCalls = 0;
  providers.embed = async () => [[1, 0, 0]];
  providers.chat = async () => {
    chatCalls += 1;
    return { content: 'cached answer', toolCalls: [], usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } };
  };

  const first = [];
  await runTurn(
    { userInput: 'capital of Indonesia?', chatProvider: 'openai', chatModel: 'gpt-4o-mini', embedProvider: 'ollama', embedModel: 'm', useSemanticCache: true, runEval: false },
    (e) => first.push(e)
  );
  assert.equal(chatCalls, 1);
  assert.ok(first.some((e) => e.type === 'cache_miss'));
  assert.ok(first.some((e) => e.type === 'cache_stored'));

  const second = [];
  await runTurn(
    { userInput: 'what is the capital of Indonesia?', chatProvider: 'openai', chatModel: 'gpt-4o-mini', embedProvider: 'ollama', embedModel: 'm', useSemanticCache: true, runEval: false },
    (e) => second.push(e)
  );
  assert.equal(chatCalls, 1); // LLM skipped!
  const hitEvt = second.find((e) => e.type === 'cache_hit');
  const completeEvt = second.find((e) => e.type === 'turn_complete');
  assert.ok(hitEvt);
  assert.equal(hitEvt.matchedQuery, 'capital of Indonesia?');
  assert.equal(completeEvt.usage.totalTokens, 0);
  assert.equal(completeEvt.savedUsage.totalTokens, 15);
});

test('respects EVAL_JUDGE_PROVIDER/MODEL env fallback and runs judge + RAGAS concurrently', async () => {
  process.env.EVAL_JUDGE_PROVIDER = 'openai';
  process.env.EVAL_JUDGE_MODEL = 'gpt-4o-mini';

  await ragStore.ensureSchema();
  await ragStore.clearDocs();
  providers.embed = async () => [[1, 0, 0]];
  await ragStore.ingest({ text: 'Hybrid RAG combines semantic and lexical.', sourceName: 's', embedProvider: 'ollama', embedModel: 'm' });

  providers.chat = async () => ({ content: 'Hybrid RAG uses both.', toolCalls: [], usage: { promptTokens: 2, completionTokens: 2, totalTokens: 4 } });
  const order = [];
  evalLib.llmJudge = async () => {
    order.push('judge-start');
    await new Promise((r) => setTimeout(r, 25));
    order.push('judge-end');
    return { helpfulness: 5, groundedness: 5, notes: 'solid' };
  };
  evalLib.ragasEval = async () => {
    order.push('ragas-start');
    await new Promise((r) => setTimeout(r, 25));
    order.push('ragas-end');
    return { faithfulness: 1, answerRelevancy: 0.9, contextPrecision: 1, contextRecall: null };
  };

  const events = [];
  await runTurn(
    { userInput: 'Explain hybrid RAG', chatProvider: 'openai', chatModel: 'gpt-4o-mini', useRag: true, embedProvider: 'ollama', embedModel: 'm', runEval: true },
    (e) => events.push(e)
  );
  // Both started before either finished -> parallel execution.
  assert.ok(order.indexOf('ragas-start') < order.indexOf('judge-end'));
  const evalEvt = events.find((e) => e.type === 'eval_result');
  assert.equal(evalEvt.evaluation.judge.helpfulness, 5);
  assert.equal(evalEvt.evaluation.ragas.faithfulness, 1);
});
