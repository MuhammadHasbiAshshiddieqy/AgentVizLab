<p align="center">
  <img src="./readme-banner.png" alt="AgentVizLab" width="640" />
</p>

# AgentVizLab

A local, real-API playground for visualizing what an AI agent is actually doing:
LLM prompts/responses, tool-call approval, hybrid RAG retrieval + data ingestion,
semantic caching, and a per-turn evaluation -- all live, all in one screen, in a
radial "Agent Loop Progress" graph plus full-width sequence diagrams, modeled on
VirtusLab's [Agent Visualization](https://virtuslab.com/agent-visualization) demo,
extended with multi-provider support, hybrid RAG, semantic cache, and evaluation.

<p align="center">
  <img src="./example.png" alt="AgentVizLab running -- agent turn with semantic cache, evaluation, and the radial Agent Loop Progress graph" width="900" />
</p>

## What it does

- **Multi-provider chat**, switchable per turn: OpenAI, Anthropic (Claude),
  Google (Gemini), and local Ollama models -- with real tool-calling support
  on all four.
- **Tools, dynamically enabled**: two mocked defaults (`getCurrentLocation`,
  `getWeather` -- deterministic sample data, zero external network calls, so
  they never fail regardless of your network) plus a UI to add your own custom
  tools (name, JSON-schema parameters, JS implementation). Every tool has a
  checkbox in the Tools Panel -- uncheck any you don't want available for the
  next turn. Every approved-by-default call still pauses for Approve/Reject,
  exactly like the reference demo, unless you flip on "auto-approve tools".
- **Hybrid RAG / data ingestion, backed by real Postgres**: paste text and watch
  it move through a 4-stage pipeline (Raw Text → Chunking → Embedding → Vector
  Store) live, with a bigger full-width breakdown below the chat showing the
  actual chunk boundaries and a representative embedding sparkline. Every
  ingest *adds* to the store -- nothing is replaced, and retrieval always
  searches everything ingested so far. Turn on "RAG" and each turn runs a real
  **hybrid search**: semantic similarity via pgvector + lexical/BM25-style
  search via Postgres full-text search (`tsvector`/`ts_rank_cd`), fused with
  Reciprocal Rank Fusion (RRF). The retrieval card shows all three lists side
  by side (Semantic / Lexical / Fused).
- **Semantic cache (Redis)**: an optional per-turn cache in front of the LLM
  call, keyed on the question + enabled tools + RAG context (not the growing
  conversation history) via embedding cosine similarity. A near-duplicate
  re-ask skips the LLM call entirely -- shown live as a cache hit/miss card and
  radial-graph node.
- **Real evaluation**: every turn with a judge configured gets agent-level
  **LLM-judge** metrics (helpfulness/groundedness). RAG turns *additionally*
  get real **RAGAS** metrics -- Faithfulness, Answer Relevancy, Context
  Precision, Context Recall (if a reference answer is supplied) -- computed by
  the actual Python `ragas` package (`scripts/ragas_eval.py`, invoked as a
  subprocess), not an approximation. Both sets of metrics show together on RAG
  turns.
- **Agent Loop Progress graph**: a compact radial hub-and-spoke diagram for an
  at-a-glance view of the current stage (User Input, Semantic Cache, RAG
  Retrieval, LLM Prompt, LLM Response, Tool Calls, Evaluation, Results).
- **Full-width sequence diagrams**: below the chat, a custom SVG swimlane
  diagram lays out every event of the current turn (User → Frontend → Server →
  Semantic Cache → Vector DB → LLM Provider → Tools) as a proper chronological
  sequence, and a matching detailed ingestion pipeline view -- both with much
  more room than the sidebar's compact widgets.

Everything server-side is plain Node (Express) with **no framework build
step** -- the frontend is a single-file React app, with React/ReactDOM/Babel
vendored locally under `public/vendor/` (not loaded from a CDN). Postgres and
Redis are hard dependencies (see Setup) since they back the real hybrid
search and semantic cache; the real RAGAS eval needs a Python venv.

## Setup

```bash
# 1. Start Postgres (pgvector) + Redis
npm run docker:up        # docker compose up -d

# 2. Python venv for real RAGAS evaluation (works on Python 3.9+ -- requirements.txt
#    pulls in eval_type_backport for pre-3.10 interpreters automatically)
python3 -m venv .venv-ragas
./.venv-ragas/bin/pip install --upgrade pip   # old system pip (<22) can't resolve ragas' deps
./.venv-ragas/bin/pip install -r requirements.txt

# 3. Node app
npm install
cp .env.example .env     # fill in API keys + DATABASE_URL/REDIS_URL/RAGAS_PYTHON_BIN
npm start                # http://localhost:3000
```

The server fails fast at startup (loud error, exit) if Postgres isn't
reachable -- run `npm run docker:up` first. You don't need every provider's
key -- only the ones you select in the UI. For Ollama, just make sure
`ollama serve` is running locally and you've pulled a chat model (and, for RAG,
an embedding model).

API keys can also be pasted directly into the header's provider config field
at runtime instead of `.env`.

## Architecture

```
docker-compose.yml      Postgres (pgvector) + Redis, for hybrid RAG + semantic cache
requirements.txt        Python deps for real RAGAS eval (ragas + langchain wrappers)
scripts/
  ragas_eval.py          Subprocess invoked by lib/eval.js: real ragas.evaluate()
                        over one turn, prints one line of JSON to stdout
server.js               Express app: routes for tools, RAG (streamed ingest),
                        approvals, and the streamed agent-turn endpoint
                        (NDJSON over HTTP). Fails fast at boot if Postgres is
                        unreachable.
providers/
  openai.js             OpenAI chat + embeddings adapter
  anthropic.js           Claude chat adapter (message-format translation,
                        tool_use/tool_result mapping, no embeddings)
  ollama.js              Local Ollama chat + embeddings adapter
  google.js               Gemini chat + embeddings adapter (message-format
                        translation, functionCall/functionResponse mapping)
  index.js               Unified chat()/embed() dispatch by provider name
lib/
  agentLoop.js           Core orchestration: semantic-cache lookup -> prompt ->
                        tool calls -> approval -> execute -> loop (max 6
                        rounds) -> eval -> done. Emits a stream of typed events
                        for the UI. RAG context is injected per-turn only --
                        never persisted into session history.
  tools.js                Default (mocked) + custom tool registry and execution
  ragStorePg.js            Postgres-backed hybrid RAG store: pgvector semantic
                        search + tsvector/ts_rank_cd lexical search, fused with
                        Reciprocal Rank Fusion (RRF) in JS. Chunking, ingest,
                        retrieve, schema migration (ensureSchema()).
  semanticCache.js         Redis-backed semantic cache for LLM calls -- looked
                        up once per turn (not per round), keyed narrowly on
                        question+tools+RAG-context so it actually hits on
                        re-asks instead of the ever-growing message history.
  eval.js                  Heuristic metrics, the generic LLM-judge, and
                        ragasEval() which spawns scripts/ragas_eval.py for
                        real RAGAS scoring.
  similarity.js            Shared cosine-similarity helper (eval.js + semanticCache.js)
  pendingApprovals.js      Bridges the streaming agent loop and the separate
                        Approve/Reject HTTP request via an awaited Promise
public/
  index.html / app.js / styles.css   Single-page React UI (no bundler).
                        Includes the radial flow graph, the hybrid-retrieval
                        3-column panel, and the full-width IngestVisualizer +
                        SwimlaneDiagram (custom SVG sequence diagrams).
  vendor/                             Locally vendored React/ReactDOM/Babel
```

### How a turn flows

1. Frontend POSTs `/api/agent/turn`; the response is a chunked NDJSON stream
   (one JSON event per line) that the browser reads incrementally and maps
   onto the radial graph, the full-width sequence diagram, and the
   conversation log in real time.
2. If semantic cache is on, the question (+ enabled tools + RAG context, if
   any) is embedded and compared against cached entries for this
   provider/model; a near-duplicate above the similarity threshold short-
   circuits straight to a cached response, skipping the LLM call entirely.
3. On a cache miss (or cache disabled): if RAG is on, the turn's query is
   embedded and matched via hybrid search (semantic + lexical, RRF-fused)
   against ingested chunks; the results are shown as a 3-column retrieval card
   and the fused list is spliced into the system prompt for this call only.
4. The LLM is called with the current message history + only the tools
   checked in the Tools Panel.
5. If it requests tool calls, each one is emitted as `tool_call_pending` and
   the server `await`s a Promise that only resolves when you POST
   `/api/approve/:approvalId` from the UI (or immediately, if auto-approve is on).
6. Approved tool calls execute server-side; results are appended to the
   conversation and the loop goes back to step 4 (up to 6 rounds). A
   tool-free, round-1 answer is stored into the semantic cache for future hits.
7. Once the model stops requesting tools, evaluation runs -- the generic judge
   whenever configured, plus real RAGAS metrics additionally on RAG turns --
   and a final `turn_complete` event closes out the turn.

### How ingestion flows

1. Frontend POSTs `/api/rag/ingest`, also NDJSON-streamed.
2. `rag_ingest_start` -> chunked (`rag_chunked`) -> embedded (`rag_embedded`,
   validated against the fixed `RAG_EMBED_DIM`) -> stored in Postgres
   (`rag_stored`) -> `rag_ingest_complete`, each driving one stage of both the
   compact sidebar pipeline and the full-width `IngestVisualizer`.

## Tests & CI

`npm test` runs `node --test` over `tests/` -- pure-logic coverage (RRF
fusion, both chunking strategies, each provider adapter's request/response
mapping via a mocked `fetch`, and the tool sandbox's isolation + timeout
behavior) that needs no live Postgres/Redis/Ollama. `.github/workflows/ci.yml`
runs the same suite on every push/PR to `main`. Things that DO need a live
service (RAG retrieval, the semantic cache, real RAGAS scoring) are verified
manually against the actual stack instead -- see `npm run docker:up` and
`npm run seed:golden`.

## Extending it

- **New provider**: add `providers/<name>.js` exporting `chat()`/`embed()`
  matching the shape in `providers/openai.js`, register it in
  `providers/index.js`, and add `lib/eval.js`'s `resolveCreds()` + (if it
  should be usable as the RAGAS judge/embed provider)
  `scripts/ragas_eval.py`'s `build_llm()`/`build_embeddings()` -- `google`
  is the reference example for all three (it reuses Gemini's
  OpenAI-compatibility endpoint in the Python script the same way `ollama`
  does).
- **New default tool**: add an entry to `DEFAULT_TOOLS` in `lib/tools.js`.
- **Semantic cache at ANN scale**: `lib/semanticCache.js` uses a RediSearch
  HNSW vector index (one index + key-prefix per
  `{chatProvider, chatModel, embedProvider, embedModel}` tuple, native
  per-entry TTL) instead of a linear JS scan -- needs `redis/redis-stack-server`
  (already the image in `docker-compose.yml`), not plain `redis`.
- **Embedding dimension changes**: a vector index's dimension is fixed at
  creation, same constraint in both places it shows up -- switching embed
  provider/model to one with a different vector size requires
  `TRUNCATE rag_chunks` + matching `RAG_EMBED_DIM` for RAG (pgvector), and
  just picking a new tuple for the semantic cache (its RediSearch indices are
  already partitioned per embed model, so old ones simply age out via TTL).
- **ragas API drift**: `scripts/ragas_eval.py` targets `ragas>=0.4`'s
  `ragas.metrics.collections` standalone metric objects built via
  `ragas.llms.llm_factory()`; if a future `ragas` release moves the surface
  again, that's the one file to update (the JSON contract with `lib/eval.js`
  stays the same either way).

## Security note

Custom tools run inside an isolated `node:vm` context with a timeout (see
`lib/toolSandbox.js`) -- no `process`, `require`, `Buffer`, or `global`
reachable from tool code, unlike a plain `new Function()`. That's context
isolation, not a hardened sandbox: Node's own docs don't guarantee `vm` is
safe against a determined attacker. Fine for local, single-user
experimentation (which is what this is for), but this app should never be
exposed on a shared network or the public internet as-is. If you want to
harden it further: run tool code in a separate process (`isolated-vm` or a
subprocess with restricted permissions), add auth, and rate-limit provider
calls.

## License

MIT -- see [LICENSE](./LICENSE).
