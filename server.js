require('dotenv').config();
const express = require('express');
const path = require('path');

const providers = require('./providers');
const toolsLib = require('./lib/tools');
const ragStore = require('./lib/ragStorePg');
const goldenSet = require('./lib/goldenSet');
const agentLoop = require('./lib/agentLoop');
const { resolveApproval } = require('./lib/pendingApprovals');

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// In-memory per-session conversation history (single-user local tool -- fine as a Map).
const sessions = new Map(); // sessionId -> generic message[]

function getHistory(sessionId) {
  if (!sessions.has(sessionId)) sessions.set(sessionId, []);
  return sessions.get(sessionId);
}

app.get('/api/meta', async (req, res) => {
  res.json({
    providers: providers.REGISTRY,
    defaultModels: providers.DEFAULT_MODELS,
    tools: toolsLib.listTools(),
    ragDocs: await ragStore.listDocs(),
    goldenSet: await goldenSet.list(),
  });
});

// --- Tools -----------------------------------------------------------------

app.get('/api/tools', (req, res) => {
  res.json(toolsLib.listTools());
});

app.post('/api/tools', (req, res) => {
  try {
    const updated = toolsLib.addCustomTool(req.body);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/tools/:name', (req, res) => {
  res.json(toolsLib.removeCustomTool(req.params.name));
});

// --- RAG ---------------------------------------------------------------

app.post('/api/rag/ingest', async (req, res) => {
  const { text, sourceName, embedProvider, embedModel, embedConfig, chunkSize, overlap, strategy } = req.body;
  if (!text || !embedProvider) return res.status(400).json({ error: 'text and embedProvider are required' });

  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const emit = (event) => res.write(JSON.stringify(event) + '\n');
  const name = sourceName || 'pasted-text';

  emit({ type: 'rag_ingest_start', sourceName: name, charCount: text.length });
  try {
    const added = await ragStore.ingest({ text, sourceName: name, embedProvider, embedModel, embedConfig, chunkSize, overlap, strategy }, emit);
    emit({ type: 'rag_ingest_complete', added, allDocs: await ragStore.listDocs() });
  } catch (err) {
    emit({ type: 'rag_ingest_error', message: err.message });
  } finally {
    res.end();
  }
});

app.get('/api/rag/docs', async (req, res) => {
  res.json(await ragStore.listDocs());
});

app.delete('/api/rag/docs', async (req, res) => {
  await ragStore.clearDocs();
  res.json({ ok: true });
});

// --- Golden set (persisted question/reference-answer pairs for repeatable eval) --

app.get('/api/golden', async (req, res) => {
  res.json(await goldenSet.list());
});

app.post('/api/golden', async (req, res) => {
  try {
    const entry = await goldenSet.add(req.body);
    res.json(entry);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/golden/:id', async (req, res) => {
  await goldenSet.remove(req.params.id);
  res.json({ ok: true });
});

// --- Approvals ---------------------------------------------------------

app.post('/api/approve/:approvalId', (req, res) => {
  const ok = resolveApproval(req.params.approvalId, { approved: !!req.body.approved });
  res.json({ ok });
});

// --- Agent turn (streamed NDJSON) --------------------------------------

app.post('/api/agent/turn', async (req, res) => {
  const {
    sessionId = 'default',
    userInput,
    chatProvider,
    chatModel,
    chatConfig,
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
  } = req.body;

  if (!userInput || !chatProvider) {
    return res.status(400).json({ error: 'userInput and chatProvider are required' });
  }

  if (resetHistory) sessions.set(sessionId, []);
  const history = getHistory(sessionId);

  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const emit = (event) => {
    res.write(JSON.stringify(event) + '\n');
  };

  try {
    const { messages } = await agentLoop.runTurn(
      {
        userInput,
        history,
        chatProvider,
        chatModel,
        chatConfig,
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
      },
      emit
    );
    sessions.set(sessionId, messages);
  } catch (err) {
    emit({ type: 'fatal_error', message: err.message });
  } finally {
    res.end();
  }
});

app.post('/api/session/reset', (req, res) => {
  const { sessionId = 'default' } = req.body;
  sessions.set(sessionId, []);
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;

Promise.all([ragStore.ensureSchema(), goldenSet.ensureSchema()])
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Agent Viz Lab running at http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error(
      `Could not connect to Postgres at ${process.env.DATABASE_URL || '(DATABASE_URL not set)'} -- ` +
      `did you run \`npm run docker:up\`? (${err.message})`
    );
    process.exit(1);
  });
