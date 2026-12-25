require('dotenv').config();
const express = require('express');
const path = require('path');

const providers = require('./providers');
const toolsLib = require('./lib/tools');
const ragStore = require('./lib/ragStorePg');
const goldenSet = require('./lib/goldenSet');
const semanticCache = require('./lib/semanticCache');
const evalLib = require('./lib/eval');
const agentLoop = require('./lib/agentLoop');
const { resolveApproval } = require('./lib/pendingApprovals');

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function validateOllamaBaseUrl(rawUrl) {
  const candidate = rawUrl || process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    const err = new Error(`Invalid Ollama base URL: "${candidate}"`);
    err.status = 400;
    throw err;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    const err = new Error('Ollama base URL must use http:// or https://');
    err.status = 400;
    throw err;
  }
  return parsed.toString().replace(/\/+$/, '');
}

function getDefaultJudge() {
  const provider = process.env.EVAL_JUDGE_PROVIDER || null;
  const model = process.env.EVAL_JUDGE_MODEL || null;
  return { provider, model };
}

function safeWriteEvent(res, event) {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(JSON.stringify(event) + '\n');
  } catch {
    // Client disconnected mid-stream.
  }
}

function setNdjsonHeaders(res) {
  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
}

function buildHealthSnapshot() {
  const storage = ragStore.getStatus();
  const golden = goldenSet.getStatus();
  const cache = semanticCache.getStatus();
  const ragas = evalLib.checkRagasStatus();
  return {
    ok: true,
    storage,
    golden,
    cache,
    ragas,
    providers: providers.getConfiguredProviders(),
    defaultJudge: getDefaultJudge(),
    ragEmbedDim: storage.embedDim,
  };
}

function createApp() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  // In-memory per-session conversation history (single-user local tool).
  const sessions = new Map();

  function getHistory(sessionId) {
    if (!sessions.has(sessionId)) sessions.set(sessionId, []);
    return sessions.get(sessionId);
  }

  // --- Health & Meta -------------------------------------------------------

  app.get('/api/health', asyncHandler(async (req, res) => {
    await Promise.all([ragStore.listDocs(), goldenSet.list(), semanticCache.getStats()]);
    res.json(buildHealthSnapshot());
  }));

  app.get('/api/meta', asyncHandler(async (req, res) => {
    const [ragDocs, ragSources, goldenEntries, cacheStats] = await Promise.all([
      ragStore.listDocs(),
      ragStore.listSources(),
      goldenSet.list(),
      semanticCache.getStats(),
    ]);
    res.json({
      providers: providers.REGISTRY,
      defaultModels: providers.DEFAULT_MODELS,
      configuredProviders: providers.getConfiguredProviders(),
      defaultJudge: getDefaultJudge(),
      health: buildHealthSnapshot(),
      tools: toolsLib.listTools(),
      ragDocs,
      ragSources,
      goldenSet: goldenEntries,
      cacheStats,
    });
  }));

  // --- Providers -----------------------------------------------------------

  app.get('/api/providers/ollama/models', asyncHandler(async (req, res) => {
    const baseUrl = validateOllamaBaseUrl(req.query.baseUrl);
    const result = await providers.listOllamaModels(baseUrl);
    res.json({ baseUrl, ...result });
  }));

  // --- Tools ---------------------------------------------------------------

  app.get('/api/tools', (req, res) => {
    res.json(toolsLib.listTools());
  });

  app.post('/api/tools', (req, res) => {
    try {
      const updated = toolsLib.addCustomTool(req.body || {});
      res.status(201).json(updated);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/tools/:name', (req, res) => {
    try {
      const updated = toolsLib.updateCustomTool(req.params.name, req.body || {});
      res.json(updated);
    } catch (err) {
      const status = /not found/i.test(err.message) ? 404 : 400;
      res.status(status).json({ error: err.message });
    }
  });

  app.post('/api/tools/test', asyncHandler(async (req, res) => {
    const { name, code, args } = req.body || {};
    const outcome = await toolsLib.testTool({ name, code, args });
    res.json(outcome);
  }));

  app.delete('/api/tools/:name', (req, res) => {
    try {
      res.json(toolsLib.removeCustomTool(req.params.name));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // --- RAG -----------------------------------------------------------------

  app.post('/api/rag/ingest', async (req, res) => {
    const { text, sourceName, embedProvider, embedModel, embedConfig, chunkSize, overlap, strategy } = req.body || {};
    if (!text || !String(text).trim() || !embedProvider) {
      return res.status(400).json({ error: 'text and embedProvider are required' });
    }

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    setNdjsonHeaders(res);
    const emit = (event) => safeWriteEvent(res, event);
    const name = String(sourceName || 'pasted-text').trim() || 'pasted-text';

    emit({ type: 'rag_ingest_start', sourceName: name, charCount: String(text).length });
    try {
      const added = await ragStore.ingest(
        {
          text: String(text),
          sourceName: name,
          embedProvider,
          embedModel,
          embedConfig,
          chunkSize,
          overlap,
          strategy,
          signal: abortController.signal,
        },
        emit
      );
      const [allDocs, allSources] = await Promise.all([ragStore.listDocs(), ragStore.listSources()]);
      emit({ type: 'rag_ingest_complete', added, allDocs, allSources });
    } catch (err) {
      if (err?.name !== 'AbortError') {
        emit({ type: 'rag_ingest_error', message: err.message });
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  app.get('/api/rag/docs', asyncHandler(async (req, res) => {
    res.json(await ragStore.listDocs());
  }));

  app.get('/api/rag/sources', asyncHandler(async (req, res) => {
    res.json(await ragStore.listSources());
  }));

  app.delete('/api/rag/docs/source/:sourceName', asyncHandler(async (req, res) => {
    const result = await ragStore.removeBySource(req.params.sourceName);
    const [allDocs, allSources] = await Promise.all([ragStore.listDocs(), ragStore.listSources()]);
    res.json({ ok: true, ...result, allDocs, allSources });
  }));

  app.delete('/api/rag/docs/:id', asyncHandler(async (req, res) => {
    const result = await ragStore.removeChunk(req.params.id);
    const [allDocs, allSources] = await Promise.all([ragStore.listDocs(), ragStore.listSources()]);
    res.json({ ok: true, ...result, allDocs, allSources });
  }));

  app.delete('/api/rag/docs', asyncHandler(async (req, res) => {
    await ragStore.clearDocs();
    res.json({ ok: true });
  }));

  // --- Semantic cache ------------------------------------------------------

  app.get('/api/cache/stats', asyncHandler(async (req, res) => {
    res.json(await semanticCache.getStats());
  }));

  app.delete('/api/cache', asyncHandler(async (req, res) => {
    const stats = await semanticCache.clear();
    res.json({ ok: true, stats });
  }));

  // --- Golden set ----------------------------------------------------------

  app.get('/api/golden', asyncHandler(async (req, res) => {
    res.json(await goldenSet.list());
  }));

  app.post('/api/golden', asyncHandler(async (req, res) => {
    const entry = await goldenSet.add(req.body || {});
    res.status(201).json(entry);
  }));

  app.put('/api/golden/:id', asyncHandler(async (req, res) => {
    const entry = await goldenSet.update(req.params.id, req.body || {});
    res.json(entry);
  }));

  app.delete('/api/golden/:id', asyncHandler(async (req, res) => {
    await goldenSet.remove(req.params.id);
    res.json({ ok: true });
  }));

  // --- Approvals -----------------------------------------------------------

  app.post('/api/approve/:approvalId', (req, res) => {
    const ok = resolveApproval(req.params.approvalId, { approved: !!req.body?.approved });
    res.json({ ok });
  });

  // --- Agent turn (streamed NDJSON) ----------------------------------------

  app.post('/api/agent/turn', async (req, res) => {
    const {
      sessionId = 'default',
      userInput,
      chatProvider,
      chatModel,
      chatConfig,
      systemPrompt,
      temperature,
      maxTokens,
      autoApprove,
      useRag,
      ragTopK,
      useReranker,
      maxRounds,
      embedProvider,
      embedModel,
      embedConfig,
      enabledTools,
      runEval,
      judgeProvider,
      judgeModel,
      judgeConfig,
      referenceAnswer,
      resetHistory,
      useSemanticCache,
      semanticCacheThreshold,
    } = req.body || {};

    if (!userInput || !String(userInput).trim() || !chatProvider) {
      return res.status(400).json({ error: 'userInput and chatProvider are required' });
    }

    if (resetHistory) sessions.set(sessionId, []);
    const history = getHistory(sessionId);

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    setNdjsonHeaders(res);
    const emit = (event) => safeWriteEvent(res, event);

    try {
      const { messages } = await agentLoop.runTurn(
        {
          userInput: String(userInput),
          history,
          chatProvider,
          chatModel,
          chatConfig,
          systemPrompt,
          temperature,
          maxTokens,
          autoApprove,
          useRag,
          ragTopK,
          useReranker,
          maxRounds,
          embedProvider,
          embedModel,
          embedConfig,
          enabledTools,
          runEval,
          judgeProvider,
          judgeModel,
          judgeConfig,
          referenceAnswer,
          useSemanticCache,
          semanticCacheThreshold,
          signal: abortController.signal,
        },
        emit
      );
      if (!abortController.signal.aborted) {
        sessions.set(sessionId, messages);
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        emit({ type: 'turn_cancelled', message: err.message || 'Turn cancelled' });
      } else {
        emit({ type: 'fatal_error', message: err.message });
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  app.post('/api/session/reset', (req, res) => {
    const { sessionId = 'default' } = req.body || {};
    sessions.set(sessionId, []);
    res.json({ ok: true });
  });

  // Global error handler so invalid IDs, JSON errors, or DB errors never crash Node.
  app.use((err, req, res, _next) => {
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (res.headersSent) {
      if (!res.writableEnded) res.end();
      return;
    }
    res.status(status).json({ error: err.message || 'Internal server error' });
  });

  return app;
}

async function initServices() {
  const [storage, golden, cache] = await Promise.all([
    ragStore.ensureSchema(),
    goldenSet.ensureSchema(),
    semanticCache.init(),
  ]);
  return { storage, golden, cache };
}

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  initServices()
    .then(({ storage, golden, cache }) => {
      const app = createApp();
      app.listen(PORT, () => {
        console.log(
          `AgentVizLab running at http://localhost:${PORT} ` +
          `[RAG=${storage.mode}, Golden=${golden.mode}, Cache=${cache.mode}]`
        );
      });
    })
    .catch((err) => {
      console.error(`Failed to initialize services (STRICT_DB=${process.env.STRICT_DB || 'false'}): ${err.message}`);
      process.exit(1);
    });
}

module.exports = { createApp, initServices };
