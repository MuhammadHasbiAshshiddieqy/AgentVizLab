<p align="center">
  <img src="./readme-banner.png" alt="AgentVizLab" width="640" />
</p>

# AgentVizLab

A local, real-API laboratory for engineering, debugging, and evaluating AI agents: multi-provider chat, human-in-the-loop tool approval, hybrid RAG (pgvector + BM25 + RRF), optional LLM reranking, semantic caching (RediSearch HNSW), and per-turn LLM-as-judge + real RAGAS evaluation — all visualized live with zero frontend build step.

<p align="center">
  <img src="./example.png" alt="AgentVizLab running -- agent turn with semantic cache, evaluation, and the radial Agent Loop Progress graph" width="900" />
</p>

## What it does

- **Multi-provider chat & embeddings**: Switch per turn between OpenAI, Anthropic (Claude — chat only), Google (Gemini), and local Ollama models (with live installed-model discovery via `GET /api/providers/ollama/models`). Supports custom system prompt, temperature, max output tokens, and abort/cancel mid-turn.
- **Tools with Human-in-the-Loop approval**: Includes two deterministic mocked defaults (`getCurrentLocation`, `getWeather`) plus a Custom Tool Studio supporting full JS functions/arrows/statement lists, JSON-schema parameter builder, live syntax validation, Edit/Remove, starter templates, and a **Dry Run Test** panel backed by `POST /api/tools/test`. Custom tools execute inside an isolated `node:vm` context with realm-isolated `args` and timeouts. Explicitly unchecking all tools disables all tools.
- **Hybrid RAG & Ingestion Pipeline**: Ingest pasted text, sample documents, or uploaded `.txt`/`.md`/`.json`/`.csv` files using `recursive` or `fixed` chunking (overlap safely clamped). Retrieval fuses semantic search (pgvector cosine similarity) with lexical search (Postgres OR-based `ts_rank_cd` or BM25 in local fallback mode) via Reciprocal Rank Fusion (RRF), with optional LLM reranking over a larger candidate pool. Manage indexed sources with expandable chunk inspection and granular delete by source or chunk ID.
- **Semantic Cache**: Per-turn lookup after RAG retrieval and before calling the LLM, keyed on `{chatProvider, chatModel, enabledTools, system+RAG context, userInput}`. Backed by RediSearch HNSW vector indices when `redis/redis-stack-server` is running, or automatically falling back to an in-memory cosine cache with TTL. Displays matched query and tokens saved on cache hits.
- **Real Evaluation**: Always-on heuristics (total latency, per-stage latency breakdown, rounds, token counts, estimated USD cost), concurrent LLM-as-judge (helpfulness/groundedness), and real Python `ragas` metrics (Faithfulness, Answer Relevancy, Context Precision, Context Recall) when RAG is active. Includes a **Golden Set** modal with CRUD, optional source document attachment, and sequential **Run All (Benchmark)** scoring.
- **Observability & Developer UX**:
  - Two-tier dark-first workbench inspired by Linear/Vercel developer tooling.
  - Responsive SVG **Agent Loop Graph** (clickable nodes, zero clipping, exact execution order: `User Input -> RAG Search -> Reranker -> Sem. Cache -> LLM Prompt -> Response -> Tool Calls -> Evaluation -> Results`).
  - Selectable Turn Inspector (click any turn header to inspect it across the graph, metrics, sequence diagram, and trace log).
  - Resizable bottom **Process Visualizations** drawer with 4 tabs: **Sequence Diagram** (click any arrow to inspect its raw JSON payload), **Ingestion Pipeline** (with real signed embedding vector sparkline, dimensions, and L2 norm), **Experiment Compare** (side-by-side Baseline vs Candidate diffs & deltas), and filterable **Event Trace** (with JSON export).
  - Command Palette (`Cmd+K` / `Ctrl+K`), System Health popover, Toast notifications, and non-sensitive `localStorage` preference persistence (API keys are never stored in `localStorage`).

## Setup

```bash
# 1. Optional: start Postgres (pgvector) + Redis Stack for production-grade vector storage
npm run docker:up        # docker compose up -d

# 2. Optional: Python venv for real RAGAS evaluation (Python 3.9+)
python3 -m venv .venv-ragas
./.venv-ragas/bin/pip install --upgrade pip
./.venv-ragas/bin/pip install -r requirements.txt

# 3. Node app (>=18)
npm install
cp .env.example .env     # fill in API keys / URLs as needed
npm start                # http://localhost:3000
```

> **Graceful Local Fallback**: If Postgres or Redis/RediSearch is not running, AgentVizLab automatically falls back to a local JSON-persisted store (`.agentviz-data/`) with real BM25 + cosine hybrid search and an in-memory TTL semantic cache. Set `STRICT_DB=true` if you prefer failing fast at startup when Docker services are down.

## Architecture

```text
docker-compose.yml        Postgres (pgvector) + Redis Stack
requirements.txt          Python deps for real RAGAS eval
scripts/
  ragas_eval.py           Subprocess invoked by lib/eval.js (strict JSON, NaN-safe, concurrent metrics)
  seed_golden.js          Seeds sample Q&A golden set entries
server.js                 Express app factory (createApp/initServices) + NDJSON streaming + abort handling
providers/
  http.js                 Shared fetchJson(), URL trimming, timeout signal, unique tool-call ID helpers
  openai.js               OpenAI chat + embeddings adapter
  anthropic.js            Anthropic Claude chat adapter (strict role merging, no empty blocks)
  google.js               Gemini chat + embeddings adapter (merged functionResponse, thought filtering)
  ollama.js               Ollama chat + embeddings + listModels() discovery
  index.js                Unified dispatch, resolveCreds(), getConfiguredProviders()
lib/
  agentLoop.js            Core turn orchestration (RAG -> Rerank -> Cache -> LLM/Tools -> Parallel Eval)
  tools.js                Default (mocked) + custom tool registry, update, compile validation, dry-run test
  toolSandbox.js          Isolated node:vm executor with realm-isolated args and timeout cleanup
  ragStorePg.js           pgvector + ts_rank_cd OR-query hybrid RAG store with local BM25 fallback
  goldenSet.js            Golden Q&A dataset CRUD with local JSON fallback
  semanticCache.js        RediSearch HNSW semantic cache with in-memory cosine/TTL fallback
  reranker.js             LLM relevance reranker with balanced JSON extraction & score clamping
  eval.js                 Heuristics, LLM-judge, RAGAS subprocess runner & status check
  pendingApprovals.js     Promise bridge for tool approvals with AbortSignal cancellation
public/
  index.html              Offline-first shell loading locally vendored React/ReactDOM/Babel
  utils.js                Shared testable Markdown, sequence, cost, status & formatting utilities
  styles.css              Dark-first developer-tool design system
  app.js                  Single-file React 18 workbench (no build step)
  vendor/                 Locally vendored React 18, ReactDOM, and Babel standalone
```

### How a turn flows

1. Frontend POSTs `/api/agent/turn` and consumes typed NDJSON events incrementally (with `AbortController` stop/cancel support).
2. **RAG & Rerank** (if enabled): embeds the query, runs hybrid search (semantic + lexical BM25/FTS, RRF-fused), optionally reranks a larger candidate pool with the LLM, and builds an ephemeral system context block (never persisted into conversation history).
3. **Semantic Cache** (if enabled): checks cosine similarity against cached entries keyed on provider, model, enabled tools, system/RAG context, and question. A cache hit replays the answer immediately with zero LLM tokens spent (`savedUsage` recorded).
4. **LLM <-> Tool Loop** (up to `maxRounds`): calls the selected chat provider. Tool calls either auto-approve or pause on `tool_call_pending` until approved/rejected via `POST /api/approve/:approvalId`. Executes approved tools server-side and loops back with results.
5. **Parallel Evaluation** (if enabled): computes heuristics and per-stage timings, and runs LLM-as-judge and real RAGAS concurrently via `Promise.all`.
6. Emits `turn_complete` closing out the turn.

## API Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Service status (RAG, Golden, Cache, RAGAS, configured env keys) |
| `GET` | `/api/meta` | Initial UI bootstrap snapshot |
| `GET` | `/api/providers/ollama/models` | Discover locally installed Ollama models (`?baseUrl=...`) |
| `GET/POST` | `/api/tools` | List or register a custom tool |
| `PUT/DELETE` | `/api/tools/:name` | Update or delete a custom tool |
| `POST` | `/api/tools/test` | Dry-run an existing tool or unsaved code with JSON args |
| `POST` | `/api/rag/ingest` | Streamed NDJSON ingestion (`chunk -> embed -> store`) |
| `GET/DELETE` | `/api/rag/docs` | List all chunks or clear store |
| `GET` | `/api/rag/sources` | List grouped sources with chunk counts and metadata |
| `DELETE` | `/api/rag/docs/source/:sourceName` | Delete all chunks for a source |
| `DELETE` | `/api/rag/docs/:id` | Delete a single chunk by ID |
| `GET/DELETE` | `/api/cache/stats` / `/api/cache` | Inspect cache metrics or flush cache |
| `GET/POST` | `/api/golden` | List or add golden set entries |
| `PUT/DELETE` | `/api/golden/:id` | Update or delete a golden set entry |
| `POST` | `/api/approve/:approvalId` | Approve or reject a pending tool call |
| `POST` | `/api/agent/turn` | Streamed NDJSON agent turn execution |
| `POST` | `/api/session/reset` | Clear conversation history for a session |

## Tests & CI

`npm test` runs `node --test "tests/**/*.test.js"` covering:
- Provider adapters (`openai`, `anthropic`, `google`, `ollama`, non-JSON HTTP error handling, tool merging, thought filtering, model discovery)
- Hybrid RAG chunking edge cases, `buildLexicalTsQuery`, BM25, RRF fusion, and local fallback end-to-end ingest/retrieve/delete
- Tool sandbox realm isolation (`args.constructor.constructor`), custom function signatures, syntax validation, updates, and dry-run testing
- Agent loop orchestration (`enabledTools: []`, approval/rejection, cancellation, cache hit, `max_rounds_reached`, parallel eval)
- Evaluation heuristics, balanced JSON extraction, reranker scoring/fallback, and `scripts/ragas_eval.py` empty-context contract
- HTTP integration tests against `createApp()`
- Shared frontend utilities (`public/utils.js`)

## Security Note

Custom tools run inside an isolated `node:vm` context with realm-isolated `args` and a bounded timeout (`lib/toolSandbox.js`) — no `process`, `require`, `Buffer`, or `global` reachable. That provides context isolation, not a hardened multi-tenant sandbox. Keep AgentVizLab for local, single-user experimentation; if deploying on a shared network, add process-level sandboxing, authentication, and rate limiting.

## License

MIT -- see [LICENSE](./LICENSE).
