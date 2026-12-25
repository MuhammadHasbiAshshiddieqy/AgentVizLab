const { useState, useEffect, useRef, useMemo, useCallback } = React;
const U = window.AgentVizUtils;

const PREFS_KEY = 'agentviz.prefs.v1';

const FLOW_STEPS = [
  { key: 'input', label: 'User Input', icon: 'message' },
  { key: 'retrieval', label: 'RAG Search', icon: 'search', ragOnly: true },
  { key: 'rerank', label: 'Reranker', icon: 'target', rerankOnly: true },
  { key: 'cache', label: 'Sem. Cache', icon: 'zap', cacheOnly: true },
  { key: 'prompt', label: 'LLM Prompt', icon: 'bot' },
  { key: 'response', label: 'Response', icon: 'messageCircle' },
  { key: 'tools', label: 'Tool Calls', icon: 'wrench' },
  { key: 'eval', label: 'Evaluation', icon: 'barChart' },
  { key: 'results', label: 'Results', icon: 'trendingUp' },
];

const INGEST_STEPS = [
  { key: 'raw', label: 'Raw Text', icon: 'fileText' },
  { key: 'chunk', label: 'Chunking', icon: 'scissors' },
  { key: 'embed', label: 'Embedding', icon: 'layers' },
  { key: 'store', label: 'Vector Store', icon: 'database' },
];

const TOOL_TEMPLATES = [
  {
    key: 'calculator',
    label: 'Calculator',
    name: 'calculate',
    description: 'Safely evaluate basic arithmetic (add, sub, mul, div) on two numbers.',
    params: [
      { name: 'a', type: 'number', required: true, description: 'First operand' },
      { name: 'b', type: 'number', required: true, description: 'Second operand' },
      { name: 'op', type: 'string', required: true, description: 'One of: add, sub, mul, div' },
    ],
    sampleArgs: '{"a": 12, "b": 4, "op": "mul"}',
    code: `({ a, b, op }) => {
  const ops = { add: a + b, sub: a - b, mul: a * b, div: b === 0 ? null : a / b };
  if (!(op in ops)) throw new Error('Unsupported op: ' + op);
  if (ops[op] === null) throw new Error('Division by zero');
  return { a, b, op, result: ops[op] };
}`,
  },
  {
    key: 'text-stats',
    label: 'Text Stats',
    name: 'textStats',
    description: 'Compute character, word, line, and sentence counts for a string.',
    params: [
      { name: 'text', type: 'string', required: true, description: 'Text to analyze' },
    ],
    sampleArgs: '{"text": "Hello AgentVizLab. Testing tools!"}',
    code: `function analyze(input) {
  const text = String(input.text || '');
  const words = text.trim() ? text.trim().split(/\\s+/).length : 0;
  const sentences = text.split(/[.!?]+/).filter((s) => s.trim()).length;
  return { chars: text.length, words, lines: text.split('\\n').length, sentences };
}`,
  },
  {
    key: 'json-fetch',
    label: 'JSON Fetch',
    name: 'fetchJson',
    description: 'Fetch a JSON document from an HTTPS endpoint.',
    params: [
      { name: 'url', type: 'string', required: true, description: 'Full HTTPS URL to fetch' },
    ],
    sampleArgs: '{"url": "https://jsonplaceholder.typicode.com/todos/1"}',
    code: `if (!args.url || !args.url.startsWith('https://')) {
  throw new Error('Provide an https:// URL');
}
const res = await fetch(args.url);
if (!res.ok) throw new Error('Upstream HTTP ' + res.status);
return await res.json();`,
  },
];

const SAMPLE_DOCS = [
  {
    key: 'hr-policy',
    label: 'Kebijakan HR (cuti & remote work)',
    sourceName: 'sample-kebijakan-hr',
    text: `Kebijakan Cuti dan Kerja Jarak Jauh — PT Contoh Sejahtera

1. Cuti Tahunan
Setiap karyawan tetap berhak atas 12 hari cuti tahunan setelah melewati masa probation 3 bulan. Cuti yang tidak diambil dalam satu tahun kalender hangus, kecuali maksimal 4 hari yang boleh dibawa ke tahun berikutnya (carry-over) dengan persetujuan atasan langsung.

2. Cuti di Luar Tanggungan
Karyawan dapat mengajukan cuti di luar tanggungan (unpaid leave) untuk keperluan mendesak. Selama periode ini, seluruh tunjangan bulanan (termasuk tunjangan internet dan transportasi) tidak dibayarkan jika durasi cuti melebihi 14 hari dalam satu bulan berjalan. Pengajuan wajib disetujui oleh manajer dan tim HR minimal 5 hari kerja sebelumnya.

3. Kerja Jarak Jauh (Remote Work)
Karyawan yang telah bekerja lebih dari 6 bulan dapat mengajukan skema kerja remote maksimal 2 hari per minggu. Selama bekerja remote, karyawan wajib tetap aktif di kanal komunikasi tim antara pukul 09.00–17.00 WIB dan menghadiri seluruh rapat terjadwal.

4. Tunjangan Internet
Perusahaan memberikan tunjangan internet sebesar Rp250.000 per bulan bagi karyawan dengan skema remote work aktif. Tunjangan ini dibayarkan bersamaan dengan gaji pokok dan tidak berlaku surut.`,
  },
  {
    key: 'tech-troubleshoot',
    label: 'Panduan Troubleshooting (API timeout)',
    sourceName: 'sample-troubleshooting',
    text: `Panduan Troubleshooting — Error 504 Gateway Timeout pada Payment API

Gejala
Klien menerima HTTP 504 saat memanggil endpoint /v1/payments/charge. Error ini muncul terutama pada jam sibuk (12.00–13.00 dan 19.00–21.00 WIB) dan biasanya berlangsung 5–10 menit sebelum pulih sendiri.

Penyebab Umum
Error 504 pada endpoint ini hampir selalu disebabkan oleh microservice payment-core yang gagal mendapat respons dari gateway bank pihak ketiga dalam batas waktu 15 detik. Penyebab sekunder yang lebih jarang adalah koneksi pool database yang habis akibat lonjakan trafik mendadak.

Langkah Penanganan
Pertama, periksa dashboard monitoring pada panel "Payment Latency" untuk memastikan apakah lonjakan berasal dari sisi bank atau dari sisi internal. Jika latency p99 melebihi 10 detik, lakukan restart terkontrol pada deployment payment-core-v2 menggunakan perintah kubectl rollout restart. Jika masalah berlanjut lebih dari 30 menit, aktifkan mode circuit breaker DEGRADED melalui panel konfigurasi, yang akan mengalihkan sementara ke jalur pembayaran cadangan.

Eskalasi
Jika downtime melebihi 1 jam tanpa perbaikan, insiden wajib dieskalasi ke on-call engineer melalui kanal #incident-alert dan dicatat sebagai insiden prioritas tinggi (P1).`,
  },
  {
    key: 'product-faq',
    label: 'FAQ Produk (Cloud Storage)',
    sourceName: 'sample-faq-produk',
    text: `FAQ Produk — NusaCloud Storage Enterprise

Kapasitas dan Harga
NusaCloud Storage Enterprise tersedia dalam tiga tingkatan: Starter (1 TB), Business (10 TB), dan Unlimited (kapasitas tanpa batas dengan fair-usage policy). Semua tingkatan menyertakan enkripsi AES-256 saat data diam dan TLS 1.3 saat data dikirim.

Batas Unggahan
Pengguna web memiliki batas maksimal unggahan tunggal sebesar 5 GB per file. Pengguna yang mengakses lewat API atau CLI resmi NusaCloud memiliki batas yang jauh lebih besar, yaitu 50 GB per file, cocok untuk backup otomatis skala besar.

Kebijakan Pemulihan Data
File yang dihapus tidak langsung hilang permanen. File masuk ke "Retention Bin" selama 30 hari untuk paket Starter dan Business, dan diperpanjang menjadi 90 hari khusus paket Unlimited. Setelah periode tersebut berakhir, file dihapus secara permanen dan tidak dapat dipulihkan dengan cara apa pun.

Sertifikasi Keamanan
NusaCloud telah tersertifikasi ISO/IEC 27001:2013 untuk Sistem Manajemen Keamanan Informasi, serta ISO 27017 khusus untuk keamanan layanan cloud. Audit kepatuhan dilakukan setiap tahun oleh pihak ketiga independen.`,
  },
];

const QUICK_PROMPTS = [
  {
    title: 'Multi-step tool calling',
    sub: 'Calls getCurrentLocation then getWeather for that city',
    prompt: 'Where am I right now and what is the weather there?',
    enableRag: false,
  },
  {
    title: 'Test semantic cache',
    sub: 'Ask twice with slight rewording to trigger a cache hit',
    prompt: 'Explain Reciprocal Rank Fusion (RRF) in two concise sentences.',
    enableRag: false,
    enableCache: true,
  },
  {
    title: 'Hybrid RAG inspection',
    sub: 'Compare semantic vs lexical BM25 vs RRF fusion columns',
    prompt: 'Kapan tunjangan internet tidak dibayarkan dan berapa besarnya?',
    enableRag: true,
  },
];

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore quota errors.
  }
}

function newIngestState() {
  const s = {};
  for (const step of INGEST_STEPS) s[step.key] = 'idle';
  return s;
}

function computeFlowFromTurn(turn, fallbackUseRag, fallbackUseCache, fallbackUseReranker) {
  const useRag = turn ? Boolean(turn.configSnapshot?.useRag) : fallbackUseRag;
  const useCache = turn ? Boolean(turn.configSnapshot?.useSemanticCache) : fallbackUseCache;
  const useReranker = turn ? Boolean(turn.configSnapshot?.useReranker) : fallbackUseReranker;
  const s = {};
  for (const step of FLOW_STEPS) {
    if (step.ragOnly && !useRag) s[step.key] = 'skipped';
    else if (step.cacheOnly && !useCache) s[step.key] = 'skipped';
    else if (step.rerankOnly && !(useRag && useReranker)) s[step.key] = 'skipped';
    else s[step.key] = 'idle';
  }
  if (!turn || !Array.isArray(turn.timeline)) return s;

  let activeKey = null;
  for (const evt of turn.timeline) {
    switch (evt.type) {
      case 'user_input':
        s.input = 'done';
        break;
      case 'rag_start':
        s.retrieval = 'active';
        activeKey = 'retrieval';
        break;
      case 'rag_retrieval':
        s.retrieval = 'done';
        if (activeKey === 'retrieval') activeKey = null;
        break;
      case 'rerank_start':
        s.rerank = 'active';
        activeKey = 'rerank';
        break;
      case 'rerank_result':
        s.rerank = 'done';
        if (activeKey === 'rerank') activeKey = null;
        break;
      case 'cache_check_start':
        s.cache = 'active';
        activeKey = 'cache';
        break;
      case 'cache_hit':
        s.cache = 'done';
        s.prompt = 'skipped';
        s.response = 'done';
        if (activeKey === 'cache') activeKey = null;
        break;
      case 'cache_miss':
      case 'cache_warning':
        s.cache = 'done';
        if (activeKey === 'cache') activeKey = null;
        break;
      case 'llm_prompt':
        s.prompt = 'active';
        s.response = 'idle';
        if (s.tools === 'active') s.tools = 'done';
        activeKey = 'prompt';
        break;
      case 'llm_response':
        if (!evt.cached) s.prompt = 'done';
        s.response = 'done';
        if (evt.toolCalls?.length) {
          s.tools = 'active';
          activeKey = 'tools';
        } else if (activeKey === 'prompt') {
          activeKey = null;
        }
        break;
      case 'tool_call_pending':
      case 'tool_call_auto_approved':
      case 'tool_executing':
        s.tools = 'active';
        activeKey = 'tools';
        break;
      case 'tool_result':
        s.tools = evt.error ? 'error' : 'active';
        break;
      case 'eval_start':
        if (s.tools === 'active') s.tools = 'done';
        s.eval = 'active';
        activeKey = 'eval';
        break;
      case 'eval_result':
        s.eval = 'done';
        if (activeKey === 'eval') activeKey = null;
        break;
      case 'turn_complete':
        if (s.tools === 'active') s.tools = 'done';
        s.results = 'done';
        activeKey = null;
        break;
      case 'error':
      case 'fatal_error':
        if (activeKey && s[activeKey] !== 'done') s[activeKey] = 'error';
        else s.results = 'error';
        break;
      case 'turn_cancelled':
        if (activeKey && s[activeKey] === 'active') s[activeKey] = 'error';
        break;
      default:
        break;
    }
  }
  return s;
}

async function streamNdjson(url, payload, onEvent, { signal } = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    let errMsg = `HTTP ${res.status}`;
    try {
      const text = await res.text();
      if (text) {
        try {
          const parsed = JSON.parse(text);
          errMsg = parsed.error || errMsg;
        } catch {
          errMsg = text.slice(0, 200);
        }
      }
    } catch {
      // keep HTTP status message
    }
    throw new Error(errMsg);
  }

  if (!res.body) throw new Error('Streaming not supported by this browser/response.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const processLine = (line) => {
    if (!line.trim()) return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      return; // Ignore malformed/partial line only; never swallow onEvent errors.
    }
    onEvent(parsed);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) processLine(line);
  }

  buffer += decoder.decode();
  if (buffer.trim()) processLine(buffer);
}

// ---------------------------------------------------------------- Icons ----

const ICON_PATHS = {
  message: <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />,
  zap: <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z" />,
  search: <><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></>,
  target: <><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="2" /></>,
  bot: <><path d="M12 8V4H8" /><rect width="16" height="12" x="4" y="8" rx="2" /><path d="M2 14h2" /><path d="M20 14h2" /><path d="M15 13v2" /><path d="M9 13v2" /></>,
  messageCircle: <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />,
  wrench: <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />,
  barChart: <><path d="M3 3v18h18" /><path d="M18 17V9" /><path d="M13 17V5" /><path d="M8 17v-3" /></>,
  trendingUp: <><polyline points="22 7 13.5 15.5 8.5 10.5 2 17" /><polyline points="16 7 22 7 22 13" /></>,
  fileText: <><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4" /><path d="M10 9H8" /><path d="M16 13H8" /><path d="M16 17H8" /></>,
  scissors: <><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M8.12 8.12 20 20" /><path d="M14.8 14.8 20 20" /><path d="M8.12 15.88 20 4" /></>,
  layers: <><path d="m12.83 2.18-8.58 3.9a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83l-8.58-3.91a2 2 0 0 0-1.66 0Z" /><path d="m2.6 12.18 8.58 3.9a2 2 0 0 0 1.66 0l8.58-3.9" /><path d="m2.6 16.68 8.58 3.9a2 2 0 0 0 1.66 0l8.58-3.9" /></>,
  database: <><ellipse cx="12" cy="5" rx="9" ry="3" /><path d="M3 5v14a9 3 0 0 0 18 0V5" /><path d="M3 12a9 3 0 0 0 18 0" /></>,
  package: <><path d="M16.5 9.4 7.5 4.21" /><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5" /><path d="M12 22V12" /></>,
  gitBranch: <><line x1="6" x2="6" y1="3" y2="15" /><circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M18 9a9 9 0 0 1-9 9" /></>,
  gitCompare: <><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M13 6h3a2 2 0 0 1 2 2v7" /><path d="M11 18H8a2 2 0 0 1-2-2V9" /></>,
  clipboardList: <><rect width="8" height="4" x="8" y="2" rx="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><path d="M12 11h4" /><path d="M12 16h4" /><path d="M8 11h.01" /><path d="M8 16h.01" /></>,
  star: <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />,
  checkCircle: <><path d="M21.8 10A10 10 0 1 1 17 3.34" /><path d="m9 11 3 3L22 4" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" /></>,
  clock: <><circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" /></>,
  user: <><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></>,
  type: <><polyline points="4 7 4 4 20 4 20 7" /><line x1="9" x2="15" y1="20" y2="20" /><line x1="12" x2="12" y1="4" y2="20" /></>,
  alertTriangle: <><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" /><line x1="12" x2="12" y1="9" y2="13" /><line x1="12" x2="12.01" y1="17" y2="17" /></>,
  x: <><path d="M18 6 6 18" /><path d="m6 6 12 12" /></>,
  check: <path d="M20 6 9 17l-5-5" />,
  play: <polygon points="6 3 20 12 6 21 6 3" />,
  square: <rect width="14" height="14" x="5" y="5" rx="2" />,
  trash: <><path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></>,
  edit: <><path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" /></>,
  copy: <><rect width="14" height="14" x="8" y="8" rx="2" ry="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></>,
  upload: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" x2="12" y1="3" y2="15" /></>,
  download: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" x2="12" y1="15" y2="3" /></>,
  refresh: <><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><path d="M8 16H3v5" /></>,
  eye: <><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></>,
  eyeOff: <><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" /><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" /><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" /><line x1="2" x2="22" y1="2" y2="22" /></>,
  activity: <path d="M22 12h-4l-3 9L9 3l-3 9H2" />,
  command: <path d="M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z" />,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  chevronRight: <path d="m9 18 6-6-6-6" />,
  terminal: <><polyline points="4 17 10 11 4 5" /><line x1="12" x2="20" y1="19" y2="19" /></>,
  plus: <><line x1="12" x2="12" y1="5" y2="19" /><line x1="5" x2="19" y1="12" y2="12" /></>,
  rotateCcw: <><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" /><path d="M3 3v5h5" /></>,
  send: <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></>,
};

function Icon({ name, size = 14, style }) {
  const path = ICON_PATHS[name];
  if (!path) return null;
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      style={{ display: 'inline-block', verticalAlign: '-2px', flexShrink: 0, ...style }}
      aria-hidden="true"
    >
      {path}
    </svg>
  );
}

function Badge({ on, children, tone }) {
  const cls = tone ? tone : (on ? 'on' : 'off');
  return <span className={`badge ${cls}`}>{children}</span>;
}

// ------------------------------------------------------------- Markdown ----

function InlineTokens({ text }) {
  const tokens = U.parseInline(text);
  return tokens.map((tok, idx) => {
    switch (tok.type) {
      case 'code': return <code key={idx}>{tok.value}</code>;
      case 'link': return <a key={idx} href={tok.href} target="_blank" rel="noopener noreferrer">{tok.label}</a>;
      case 'strong': return <strong key={idx}>{tok.value}</strong>;
      case 'em': return <em key={idx}>{tok.value}</em>;
      default: return tok.value;
    }
  });
}

function CodeBlock({ lang, code }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }).catch(() => {});
  };
  return (
    <div className="md-code-block">
      <div className="md-code-head">
        <span>{lang || 'text'}</span>
        <button type="button" className="small-btn ghost" style={{ padding: '2px 6px', fontSize: 10.5 }} onClick={copy}>
          <Icon name={copied ? 'check' : 'copy'} size={12} /> {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>{code}</pre>
    </div>
  );
}

function Markdown({ text }) {
  const blocks = useMemo(() => U.parseMarkdown(text), [text]);
  if (!blocks.length) return null;
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.type) {
          case 'code':
            return <CodeBlock key={i} lang={b.lang} code={b.code} />;
          case 'heading': {
            const Tag = `h${Math.min(4, Math.max(1, b.level))}`;
            return <Tag key={i}><InlineTokens text={b.text} /></Tag>;
          }
          case 'hr':
            return <hr key={i} />;
          case 'blockquote':
            return (
              <blockquote key={i}>
                {b.lines.map((l, j) => <div key={j}><InlineTokens text={l} /></div>)}
              </blockquote>
            );
          case 'table':
            return (
              <div className="md-table-wrap" key={i}>
                <table className="md-table">
                  <thead>
                    <tr>{b.headers.map((h, j) => <th key={j}><InlineTokens text={h} /></th>)}</tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, ri) => (
                      <tr key={ri}>{r.map((cell, ci) => <td key={ci}><InlineTokens text={cell} /></td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'ul':
            return <ul key={i}>{b.items.map((it, j) => <li key={j}><InlineTokens text={it} /></li>)}</ul>;
          case 'ol':
            return <ol key={i}>{b.items.map((it, j) => <li key={j}><InlineTokens text={it} /></li>)}</ol>;
          default:
            return (
              <p key={i}>
                {b.text.split('\n').map((line, j) => (
                  <React.Fragment key={j}>
                    {j > 0 && <br />}
                    <InlineTokens text={line} />
                  </React.Fragment>
                ))}
              </p>
            );
        }
      })}
    </>
  );
}

// ---------------------------------------------------------------- Tools ----

const DEFAULT_TOOL_CODE = `// Write a bare statement list referencing \`args\`, OR a full function / arrow:
//   ({ city }) => ({ city, status: 'ok' })
//   async function lookup(input) { ... }
if (!args.city) {
  throw new Error('city is required');
}
return { city: args.city, note: 'sample tool response' };`;

const PARAM_TYPES = ['string', 'number', 'boolean', 'array', 'object'];

function schemaToParamRows(parameters) {
  const props = parameters?.properties || {};
  const required = new Set(parameters?.required || []);
  return Object.entries(props).map(([name, def]) => ({
    name,
    type: def?.type || 'string',
    required: required.has(name),
    description: def?.description || '',
  }));
}

function ToolModal({ editingTool, onSave, onClose, notify }) {
  const isEdit = Boolean(editingTool);
  const [name, setName] = useState(editingTool?.name || '');
  const [description, setDescription] = useState(editingTool?.description || '');
  const [params, setParams] = useState(() => (editingTool ? schemaToParamRows(editingTool.parameters) : []));
  const [code, setCode] = useState(editingTool?.code || DEFAULT_TOOL_CODE);
  const [testArgs, setTestArgs] = useState('{}');
  const [testResult, setTestResult] = useState(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const addParam = () => setParams((p) => [...p, { name: '', type: 'string', required: true, description: '' }]);
  const updateParam = (i, patch) => setParams((p) => p.map((row, idx) => (idx === i ? { ...row, ...patch } : row)));
  const removeParam = (i) => setParams((p) => p.filter((_, idx) => idx !== i));

  const applyTemplate = (tpl) => {
    if (!isEdit) setName(tpl.name);
    setDescription(tpl.description);
    setParams(tpl.params.map((p) => ({ ...p })));
    setCode(tpl.code);
    setTestArgs(tpl.sampleArgs);
    setTestResult(null);
    setErr('');
  };

  const runDryTest = async () => {
    setTesting(true);
    setTestResult(null);
    setErr('');
    let parsedArgs = {};
    try {
      parsedArgs = testArgs.trim() ? JSON.parse(testArgs) : {};
    } catch (e) {
      setTestResult({ ok: false, error: `Invalid JSON args: ${e.message}`, durationMs: 0 });
      setTesting(false);
      return;
    }
    try {
      const res = await fetch('/api/tools/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, args: parsedArgs }),
      });
      const data = await res.json();
      setTestResult(data);
    } catch (e) {
      setTestResult({ ok: false, error: e.message, durationMs: 0 });
    }
    setTesting(false);
  };

  const submit = async () => {
    const properties = {};
    const required = [];
    for (const p of params) {
      const pname = p.name.trim();
      if (!pname) continue;
      properties[pname] = { type: p.type, ...(p.description.trim() ? { description: p.description.trim() } : {}) };
      if (p.required) required.push(pname);
    }
    const parameters = { type: 'object', properties, ...(required.length ? { required } : {}) };
    setSaving(true);
    setErr('');
    try {
      await onSave({ name: name.trim(), description, parameters, code }, isEdit);
      notify(isEdit ? `Updated tool "${name.trim()}"` : `Added tool "${name.trim()}"`, 'success');
      onClose();
    } catch (e) {
      setErr(e.message);
    }
    setSaving(false);
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={isEdit ? 'Edit Custom Tool' : 'Add Custom Tool'}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 660 }}>
        <h3><Icon name="wrench" /> {isEdit ? `Edit Tool — ${editingTool.name}` : 'Add Custom Tool'}</h3>

        {!isEdit && (
          <div className="btn-row" style={{ marginBottom: 10 }}>
            <span className="desc-xs">Templates:</span>
            {TOOL_TEMPLATES.map((tpl) => (
              <button key={tpl.key} type="button" className="small-btn" onClick={() => applyTemplate(tpl)}>
                {tpl.label}
              </button>
            ))}
          </div>
        )}

        <div className="field">
          <label>Name (JS identifier)</label>
          <input value={name} disabled={isEdit} onChange={(e) => setName(e.target.value)} placeholder="lookupOrder" className="mono" />
        </div>
        <div className="field">
          <label>Description (shown to the LLM)</label>
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Look up an order by ID" />
        </div>

        <div className="field">
          <label>Parameters</label>
          {params.length === 0 && <div className="desc-xs" style={{ marginBottom: 4 }}>No parameters yet — the tool takes no arguments.</div>}
          {params.map((p, i) => (
            <div className="param-row" key={i}>
              <div className="param-row-top">
                <input placeholder="name" className="mono" value={p.name} onChange={(e) => updateParam(i, { name: e.target.value })} />
                <select value={p.type} onChange={(e) => updateParam(i, { type: e.target.value })} style={{ width: 96 }}>
                  {PARAM_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <label className="inline">
                  <input type="checkbox" checked={p.required} onChange={(e) => updateParam(i, { required: e.target.checked })} /> req
                </label>
                <button type="button" className="small-btn danger" onClick={() => removeParam(i)} aria-label="Remove parameter"><Icon name="x" size={12} /></button>
              </div>
              <input
                placeholder="description (optional, shown to the LLM)"
                value={p.description}
                onChange={(e) => updateParam(i, { description: e.target.value })}
                style={{ width: '100%', marginTop: 5 }}
              />
            </div>
          ))}
          <button type="button" className="small-btn" onClick={addParam} style={{ alignSelf: 'flex-start', marginTop: 4 }}>
            <Icon name="plus" size={12} /> Add parameter
          </button>
        </div>

        <div className="field">
          <label>Implementation — bare statements using <code>args</code>, or any <code>function(x) {'{'}...{'}'}</code> / <code>({'{'} x {'}'}) =&gt; ...</code>. Isolated <code>node:vm</code> context (5s timeout).</label>
          <textarea className="code-editor" rows={8} value={code} onChange={(e) => setCode(e.target.value)} spellCheck={false} />
        </div>

        <div className="panel-card" style={{ background: 'var(--bg)' }}>
          <div className="sidebar-section-head" style={{ marginBottom: 6 }}>
            <h2 style={{ margin: 0 }}>Test Run (Dry Run)</h2>
            <button type="button" className="small-btn" disabled={testing || !code.trim()} onClick={runDryTest}>
              <Icon name="play" size={11} /> {testing ? 'Running...' : 'Run Test'}
            </button>
          </div>
          <input
            value={testArgs}
            onChange={(e) => setTestArgs(e.target.value)}
            placeholder='{"city": "Jakarta"}'
            className="mono"
            style={{ width: '100%' }}
          />
          {testResult && (
            <pre className="raw-json" style={{ marginTop: 6, color: testResult.ok ? 'var(--green)' : 'var(--red)' }}>
              {testResult.ok
                ? `OK (${testResult.durationMs}ms)\n${JSON.stringify(testResult.result, null, 2)}`
                : `ERROR (${testResult.durationMs}ms): ${testResult.error}`}
            </pre>
          )}
        </div>

        {err && <div className="text-red" style={{ fontSize: 12, marginBottom: 8 }}>{err}</div>}
        <div className="btn-row">
          <button type="button" className="btn secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={saving || !name.trim() || !code.trim()} onClick={submit}>
            {saving ? 'Saving...' : (isEdit ? 'Save Changes' : 'Add Tool')}
          </button>
        </div>
      </div>
    </div>
  );
}

function ToolsPanel({ tools, enabled, onToggle, onSetAll, onSave, onRemove, notify }) {
  const [modalTool, setModalTool] = useState(undefined); // undefined=closed, null=new, object=edit

  return (
    <div>
      <div className="sidebar-section-head">
        <h2>Tools ({enabled.length}/{tools.length})</h2>
        <div className="btn-row" style={{ marginTop: 0 }}>
          <button type="button" className="link-btn" onClick={() => onSetAll(tools.map((t) => t.name))}>All</button>
          <span className="muted">/</span>
          <button type="button" className="link-btn" onClick={() => onSetAll([])}>None</button>
        </div>
      </div>
      <div className="desc" style={{ marginBottom: 10 }}>
        Uncheck any tool to exclude it from the next turn. Explicit empty selection disables all tools.
      </div>
      {tools.map((t) => (
        <div className="panel-card" key={t.name}>
          <label className="tool-row">
            <input type="checkbox" checked={enabled.includes(t.name)} onChange={() => onToggle(t.name)} />
            <div className="tool-row-body">
              <div className="title">
                <span className="mono">{t.name}</span>
                {t.isDefault ? <Badge tone="green">default</Badge> : <Badge tone="violet">custom</Badge>}
                {t.mocked && <Badge tone="cyan">mocked</Badge>}
              </div>
              <div className="desc">{t.description || 'No description'}</div>
            </div>
          </label>
          {!t.isDefault && (
            <div className="btn-row">
              <button type="button" className="small-btn" onClick={() => setModalTool(t)}><Icon name="edit" size={11} /> Edit</button>
              <button type="button" className="small-btn danger" onClick={() => onRemove(t.name)}><Icon name="trash" size={11} /> Remove</button>
            </div>
          )}
        </div>
      ))}
      <button type="button" className="add-tool-btn" onClick={() => setModalTool(null)}>
        <Icon name="plus" size={13} /> Add Custom Tool
      </button>

      {modalTool !== undefined && (
        <ToolModal
          editingTool={modalTool}
          onSave={onSave}
          onClose={() => setModalTool(undefined)}
          notify={notify}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ RAG ----

function IngestPipeline({ state, meta }) {
  return (
    <div className="ingest-pipeline">
      {INGEST_STEPS.map((s, i) => (
        <React.Fragment key={s.key}>
          <div className={`ingest-step ${state[s.key] || 'idle'}`}>
            <div className="ingest-icon"><Icon name={s.icon} size={16} /></div>
            <div className="ingest-label">{s.label}</div>
            {meta[s.key] && <div className="ingest-meta">{meta[s.key]}</div>}
          </div>
          {i < INGEST_STEPS.length - 1 && <div className="ingest-arrow"><Icon name="chevronRight" size={12} /></div>}
        </React.Fragment>
      ))}
    </div>
  );
}

function RagPanel({ docs, sources, providersList, embedProvider, setEmbedProvider, embedModel, setEmbedModel, onIngest, onClear, onDeleteSource, onDeleteChunk }) {
  const [text, setText] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [strategy, setStrategy] = useState('recursive');
  const [chunkSize, setChunkSize] = useState(500);
  const [overlap, setOverlap] = useState(80);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ingestState, setIngestState] = useState(null);
  const [ingestMeta, setIngestMeta] = useState({});
  const [expandedSource, setExpandedSource] = useState(null);

  const safeOverlap = Math.min(overlap, Math.max(0, chunkSize - 1));

  const onFilePick = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setText(content);
      setSourceName(file.name.replace(/\.[^.]+$/, ''));
      setErr('');
    } catch (ex) {
      setErr(`Failed to read file: ${ex.message}`);
    }
    e.target.value = '';
  };

  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setErr('');
    const nextState = newIngestState();
    setIngestState(nextState);
    setIngestMeta({});
    let activeStep = 'raw';

    try {
      await onIngest(
        { text, sourceName: sourceName.trim() || 'pasted-text', strategy, chunkSize, overlap: safeOverlap },
        (evt) => {
          switch (evt.type) {
            case 'rag_ingest_start':
              activeStep = 'chunk';
              setIngestState((s) => ({ ...s, raw: 'done', chunk: 'active' }));
              setIngestMeta((m) => ({ ...m, raw: `${evt.charCount}ch` }));
              break;
            case 'rag_chunked':
              activeStep = 'embed';
              setIngestState((s) => ({ ...s, chunk: 'done', embed: 'active' }));
              setIngestMeta((m) => ({ ...m, chunk: `${evt.chunkCount} chunks` }));
              break;
            case 'rag_embedded':
              activeStep = 'store';
              setIngestState((s) => ({ ...s, embed: 'done', store: 'active' }));
              setIngestMeta((m) => ({ ...m, embed: `${evt.dimensions}d` }));
              break;
            case 'rag_stored':
              activeStep = null;
              setIngestState((s) => ({ ...s, store: 'done' }));
              setIngestMeta((m) => ({ ...m, store: `${evt.totalDocs} rows` }));
              break;
            case 'rag_ingest_error':
              setIngestState((s) => ({ ...s, [activeStep || 'embed']: 'error' }));
              setErr(evt.message);
              break;
          }
        }
      );
      // Clear input only when ingestion completes without error.
      setText('');
      setSourceName('');
    } catch (e) {
      setIngestState((s) => (s ? { ...s, [activeStep || 'embed']: 'error' } : s));
      setErr(e.message);
    }
    setBusy(false);
  };

  return (
    <div>
      <div className="sidebar-section-head">
        <h2>Embedding Model</h2>
      </div>
      <div className="panel-card">
        <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
          <select value={embedProvider} onChange={(e) => setEmbedProvider(e.target.value)} style={{ width: 96 }}>
            {providersList.filter((p) => p !== 'anthropic').map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <input type="text" placeholder="embedding model" value={embedModel} onChange={(e) => setEmbedModel(e.target.value)} className="mono" style={{ flex: 1, minWidth: 0 }} />
        </div>
        <div className="desc-xs">Used for both RAG document ingestion and Semantic Cache embeddings.</div>
      </div>

      <div className="sidebar-section-head" style={{ marginTop: 14 }}>
        <h2>Ingest Document</h2>
        <label className="file-drop-label">
          <Icon name="upload" size={11} /> Upload
          <input type="file" accept=".txt,.md,.json,.csv" style={{ display: 'none' }} onChange={onFilePick} />
        </label>
      </div>
      <div className="panel-card">
        <select
          value=""
          onChange={(e) => {
            const sample = SAMPLE_DOCS.find((s) => s.key === e.target.value);
            if (sample) { setText(sample.text); setSourceName(sample.sourceName); setErr(''); }
          }}
          style={{ width: '100%', marginBottom: 8 }}
        >
          <option value="">Load a sample document...</option>
          {SAMPLE_DOCS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        <input placeholder="Source name (optional)" className="mono" style={{ width: '100%', marginBottom: 8 }} value={sourceName} onChange={(e) => setSourceName(e.target.value)} />
        <textarea rows={4} placeholder="Paste text to chunk, embed, and store..." value={text} onChange={(e) => setText(e.target.value)} style={{ width: '100%', marginBottom: 8 }} />
        <select value={strategy} onChange={(e) => setStrategy(e.target.value)} style={{ width: '100%', marginBottom: 8 }}>
          <option value="recursive">Recursive (paragraph / sentence aware)</option>
          <option value="fixed">Fixed-size (character window)</option>
        </select>
        <div className="chunk-config-row">
          <label className="inline">size
            <input
              type="number" min="50" max="4000" value={chunkSize}
              onChange={(e) => {
                const nextSize = U.clampNumber(e.target.value, 50, 4000, 500);
                setChunkSize(nextSize);
                if (overlap >= nextSize) setOverlap(Math.max(0, nextSize - 1));
              }}
            />
          </label>
          <label className="inline">overlap
            <input
              type="number" min="0" max={Math.max(0, chunkSize - 1)} value={safeOverlap}
              onChange={(e) => setOverlap(U.clampNumber(e.target.value, 0, Math.max(0, chunkSize - 1), 0))}
            />
          </label>
        </div>
        {err && <div className="text-red" style={{ fontSize: 11, marginBottom: 6 }}>{err}</div>}
        <div className="btn-row">
          <button type="button" className="small-btn primary" disabled={busy || !text.trim()} onClick={submit}>
            <Icon name="layers" size={12} /> {busy ? 'Ingesting...' : 'Ingest'}
          </button>
          {docs.length > 0 && (
            <button type="button" className="small-btn danger" onClick={onClear}>
              <Icon name="trash" size={12} /> Clear ({docs.length})
            </button>
          )}
        </div>
        {ingestState && <IngestPipeline state={ingestState} meta={ingestMeta} />}
      </div>

      <div className="sidebar-section-head" style={{ marginTop: 14 }}>
        <h2>Indexed Sources ({sources.length})</h2>
      </div>
      {sources.length === 0 && <div className="desc">No documents ingested yet.</div>}
      {sources.map((src) => {
        const isOpen = expandedSource === src.sourceName;
        const srcChunks = docs.filter((d) => d.metadata.sourceName === src.sourceName);
        return (
          <div className="source-card" key={src.sourceName}>
            <div className="source-head" onClick={() => setExpandedSource(isOpen ? null : src.sourceName)}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="source-name" title={src.sourceName}>
                  <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={12} style={{ marginRight: 4 }} />
                  {src.sourceName}
                </div>
                <div className="source-meta mono">
                  {src.chunkCount} chunks · {src.totalChars} chars · {src.strategy || 'fixed'}
                </div>
              </div>
              <button
                type="button"
                className="small-btn danger"
                style={{ padding: '3px 6px' }}
                title="Delete source"
                onClick={(e) => { e.stopPropagation(); onDeleteSource(src.sourceName); }}
              >
                <Icon name="trash" size={11} />
              </button>
            </div>
            {isOpen && (
              <div className="source-chunks">
                {srcChunks.map((c) => (
                  <div className="rag-chunk-row" key={c.id}>
                    <div className="rag-chunk-row-head">
                      <span>#{c.id} · chunk {c.metadata.chunkIndex} ({c.text.length}ch)</span>
                      <button type="button" className="link-btn text-red" style={{ color: 'var(--red)', fontSize: 10 }} onClick={() => onDeleteChunk(c.id)}>del</button>
                    </div>
                    <div className="desc-xs" style={{ color: 'var(--text)' }}>{c.text.slice(0, 180)}{c.text.length > 180 ? '...' : ''}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- Config ---

function ConfigPanel({
  providersList, systemPrompt, setSystemPrompt, temperature, setTemperature,
  maxTokens, setMaxTokens, useCustomJudge, setUseCustomJudge,
  judgeProvider, setJudgeProvider, judgeModel, setJudgeModel,
  defaultJudge, referenceAnswer, setReferenceAnswer,
  cacheStats, onRefreshCache, onClearCache,
  ollamaBaseUrl, onSelectOllamaModel, notify,
}) {
  const [ollamaModels, setOllamaModels] = useState([]);
  const [loadingOllama, setLoadingOllama] = useState(false);
  const [ollamaErr, setOllamaErr] = useState('');

  const fetchOllama = async () => {
    setLoadingOllama(true);
    setOllamaErr('');
    try {
      const res = await fetch(`/api/providers/ollama/models?baseUrl=${encodeURIComponent(ollamaBaseUrl)}`);
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setOllamaErr(data.error || 'Could not reach Ollama');
        setOllamaModels([]);
      } else {
        setOllamaModels(data.models || []);
        notify(`Loaded ${data.models?.length || 0} Ollama model(s)`, 'success');
      }
    } catch (e) {
      setOllamaErr(e.message);
    }
    setLoadingOllama(false);
  };

  return (
    <div>
      <div className="sidebar-section-head"><h2>Prompt &amp; Sampling</h2></div>
      <div className="panel-card">
        <div className="field">
          <label>System Prompt (optional, ephemeral per turn)</label>
          <textarea rows={3} value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} placeholder="e.g. You are a concise senior systems engineer..." />
        </div>
        <div className="field">
          <label style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span>Temperature</span>
            <span className="mono">{temperature.toFixed(2)}</span>
          </label>
          <input type="range" min="0" max="2" step="0.05" value={temperature} onChange={(e) => setTemperature(parseFloat(e.target.value))} />
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label>Max Output Tokens</label>
          <input
            type="number" min="64" max="16384" step="64" value={maxTokens}
            className="mono"
            onChange={(e) => setMaxTokens(U.clampNumber(e.target.value, 64, 16384, 2048))}
          />
        </div>
      </div>

      <div className="sidebar-section-head" style={{ marginTop: 14 }}><h2>Evaluation &amp; Judge</h2></div>
      <div className="panel-card">
        <label className="inline" style={{ marginBottom: 8 }}>
          <input type="checkbox" checked={useCustomJudge} onChange={(e) => setUseCustomJudge(e.target.checked)} />
          Override judge provider / model
        </label>
        {!useCustomJudge && (
          <div className="desc-xs" style={{ marginBottom: 8 }}>
            Defaults to: <span className="mono">{defaultJudge?.provider ? `${defaultJudge.provider} / ${defaultJudge.model || '(default)'}` : 'active chat model'}</span>
          </div>
        )}
        {useCustomJudge && (
          <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
            <select value={judgeProvider} onChange={(e) => setJudgeProvider(e.target.value)} style={{ width: 96 }}>
              {providersList.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
            <input type="text" value={judgeModel} onChange={(e) => setJudgeModel(e.target.value)} placeholder="judge model" className="mono" style={{ flex: 1, minWidth: 0 }} />
          </div>
        )}
        <div className="field" style={{ marginBottom: 0 }}>
          <label>Reference Answer (enables RAGAS Context Recall)</label>
          <textarea rows={2} value={referenceAnswer} onChange={(e) => setReferenceAnswer(e.target.value)} placeholder="Ground-truth expected answer..." />
        </div>
      </div>

      <div className="sidebar-section-head" style={{ marginTop: 14 }}><h2>Semantic Cache</h2></div>
      <div className="panel-card">
        {cacheStats ? (
          <div className="eval-metrics" style={{ marginBottom: 8 }}>
            <div className="metric-tile"><div className="v" style={{ fontSize: 13 }}>{cacheStats.mode}</div><div className="k">Backend</div></div>
            <div className="metric-tile"><div className="v" style={{ fontSize: 13 }}>{cacheStats.entries}</div><div className="k">Entries</div></div>
            <div className="metric-tile"><div className="v green" style={{ fontSize: 13 }}>{cacheStats.hits}</div><div className="k">Hits</div></div>
            <div className="metric-tile"><div className="v muted" style={{ fontSize: 13 }}>{cacheStats.misses}</div><div className="k">Misses</div></div>
          </div>
        ) : <div className="desc-xs">Loading cache stats...</div>}
        <div className="btn-row">
          <button type="button" className="small-btn" onClick={onRefreshCache}><Icon name="refresh" size={11} /> Refresh</button>
          <button type="button" className="small-btn danger" onClick={onClearCache}><Icon name="trash" size={11} /> Flush Cache</button>
        </div>
      </div>

      <div className="sidebar-section-head" style={{ marginTop: 14 }}><h2>Ollama Models</h2></div>
      <div className="panel-card">
        <div className="desc-xs" style={{ marginBottom: 6 }}>Endpoint: <span className="mono">{ollamaBaseUrl}</span></div>
        <button type="button" className="small-btn" disabled={loadingOllama} onClick={fetchOllama} style={{ width: '100%', justifyContent: 'center' }}>
          <Icon name="refresh" size={12} /> {loadingOllama ? 'Checking...' : 'Discover Installed Models'}
        </button>
        {ollamaErr && <div className="text-red" style={{ fontSize: 11, marginTop: 6 }}>{ollamaErr}</div>}
        {ollamaModels.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
            {ollamaModels.map((m) => (
              <div key={m.name} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 11 }}>
                <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.name}</span>
                <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                  <button type="button" className="small-btn" style={{ padding: '2px 5px', fontSize: 10 }} onClick={() => onSelectOllamaModel('chat', m.name)}>chat</button>
                  <button type="button" className="small-btn" style={{ padding: '2px 5px', fontSize: 10 }} onClick={() => onSelectOllamaModel('embed', m.name)}>embed</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ Conversation --

function HybridRetrievalPanel({ retrieval }) {
  if (!retrieval) return null;
  const { semantic = [], lexical = [], fused = [], reranked, note, mode } = retrieval;
  if (!semantic.length && !lexical.length) {
    return (
      <div className="msg-block rag">
        <div className="lbl"><Icon name="search" size={12} /> RAG Retrieval {mode && <Badge tone="cyan">{mode}</Badge>}</div>
        <div className="desc">{note || 'No matches found.'}</div>
      </div>
    );
  }
  const Col = ({ title, items, tone }) => (
    <div className="hybrid-col">
      <div className="hybrid-col-head" style={{ color: `var(--${tone})`, borderColor: `var(--${tone})` }}>{title}</div>
      {items.length === 0 && <div className="hybrid-empty">no matches</div>}
      {items.map((r, i) => (
        <div className="hybrid-item" key={`${tone}-${r.id}-${i}`}>
          <span className="hybrid-rank">#{i + 1}</span>
          <span className="hybrid-score" style={{ color: `var(--${tone})` }}>{Number(r.score || 0).toFixed(3)}</span>
          <span className="hybrid-text">{r.text.slice(0, 96)}{r.text.length > 96 ? '...' : ''}</span>
        </div>
      ))}
    </div>
  );
  return (
    <div className="msg-block rag">
      <div className="lbl">
        <Icon name="search" size={12} /> Hybrid RAG Retrieval
        {mode && <Badge tone="cyan">{mode}</Badge>}
        {retrieval.durationMs != null && <span className="mono muted">{U.formatLatency(retrieval.durationMs)}</span>}
      </div>
      <div className="hybrid-merge-note">
        Semantic + Lexical (BM25) fused with RRF{reranked ? ', then re-scored by LLM reranker' : ''}.
        {note ? ` Note: ${note}` : ''}
      </div>
      <div className="hybrid-grid">
        <Col title={<><Icon name="layers" size={11} /> Semantic</>} items={semantic} tone="violet" />
        <Col title={<><Icon name="type" size={11} /> Lexical (BM25)</>} items={lexical} tone="orange" />
        <Col title={<><Icon name="gitBranch" size={11} /> {reranked ? 'Fused (RRF)' : 'Fused (Prompt)'}</>} items={fused} tone="cyan" />
        {reranked && <Col title={<><Icon name="target" size={11} /> Reranked (Prompt)</>} items={reranked} tone="green" />}
      </div>
    </div>
  );
}

function ToolApproveBox({ evt, decidedEvt, onDecide }) {
  const [submitting, setSubmitting] = useState(false);

  const decide = async (approved) => {
    setSubmitting(true);
    try {
      await onDecide(evt.approvalId, approved);
    } finally {
      setSubmitting(false);
    }
  };

  if (decidedEvt) {
    const tone = decidedEvt.cancelled ? 'orange' : decidedEvt.approved ? 'green' : 'red';
    const label = decidedEvt.cancelled ? 'Cancelled' : decidedEvt.approved ? 'Approved' : 'Rejected';
    return (
      <div className="tool-approve-box decided">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>{evt.name}({JSON.stringify(evt.args)})</span>
          <Badge tone={tone}>{label}</Badge>
        </div>
      </div>
    );
  }

  return (
    <div className="tool-approve-box">
      <div style={{ fontWeight: 600, fontSize: 12, color: 'var(--orange)', display: 'flex', alignItems: 'center', gap: 6 }}>
        <Icon name="clock" size={13} /> Tool approval required
      </div>
      <div className="code">{evt.name}({JSON.stringify(evt.args, null, 2)})</div>
      <div className="btn-row">
        <button type="button" className="btn reject" disabled={submitting} onClick={() => decide(false)}>
          <Icon name="x" size={12} /> Reject
        </button>
        <button type="button" className="btn approve" disabled={submitting} onClick={() => decide(true)}>
          <Icon name="check" size={12} /> {submitting ? 'Sending...' : 'Approve & Execute'}
        </button>
      </div>
    </div>
  );
}

function RoundCard({ round, events, turnComplete, turnError, onDecide }) {
  const [showRaw, setShowRaw] = useState(false);
  const status = U.computeRoundStatus(events, turnComplete, turnError);
  const decidedById = useMemo(() => {
    const map = {};
    for (const e of events) {
      if (e.type === 'tool_call_decided') map[e.approvalId] = e;
    }
    return map;
  }, [events]);

  const statusLabels = {
    completed: 'completed',
    running: 'running',
    waiting_approval: 'awaiting approval',
    running_tools: 'executing tools',
    error: 'error',
  };

  return (
    <div className="round-card">
      <div className="round-head">
        <div className="r-title">
          <Icon name="bot" size={14} /> Round {round}
          <span className={`status-pill ${status}`}>{statusLabels[status] || status}</span>
        </div>
        <button type="button" className="link-btn" onClick={() => setShowRaw((v) => !v)}>
          {showRaw ? 'Hide JSON' : 'Raw JSON'}
        </button>
      </div>
      {events.map((e, i) => (
        <EventBlock key={i} evt={e} decidedEvt={e.approvalId ? decidedById[e.approvalId] : null} onDecide={onDecide} />
      ))}
      {showRaw && <pre className="raw-json">{JSON.stringify(events, null, 2)}</pre>}
    </div>
  );
}

function EventBlock({ evt, decidedEvt, onDecide }) {
  switch (evt.type) {
    case 'llm_response':
      return (
        <div className="msg-block assistant">
          <div className="lbl">
            <Icon name="message" size={11} /> LLM Response
            {evt.cached && <Badge tone="green">from cache</Badge>}
            {evt.durationMs != null && !evt.cached && <span className="mono muted">{U.formatLatency(evt.durationMs)}</span>}
            {evt.usage?.totalTokens != null && !evt.cached && (
              <span className="mono muted">{U.formatTokens(evt.usage.totalTokens)} tok</span>
            )}
          </div>
          {evt.reasoning && (
            <details className="reasoning-details">
              <summary>Thought / Reasoning trace</summary>
              <pre>{evt.reasoning}</pre>
            </details>
          )}
          {evt.content ? <Markdown text={evt.content} /> : <i className="muted">(requested {evt.toolCalls?.length || 0} tool call(s))</i>}
        </div>
      );
    case 'tool_call_pending':
      return <ToolApproveBox evt={evt} decidedEvt={decidedEvt} onDecide={onDecide} />;
    case 'tool_call_auto_approved':
      return (
        <div className="msg-block tool">
          <div className="lbl"><Icon name="gear" size={11} /> Auto-approved</div>
          <span className="mono" style={{ fontSize: 11.5 }}>{evt.name}({JSON.stringify(evt.args)})</span>
        </div>
      );
    case 'tool_executing':
      return (
        <div className="msg-block tool">
          <div className="lbl"><Icon name="terminal" size={11} /> Executing <span className="mono">{evt.name}</span>...</div>
        </div>
      );
    case 'tool_result':
      return (
        <div className={`msg-block ${evt.error ? 'error' : evt.rejected ? 'warn' : 'tool'}`}>
          <div className="lbl">
            <Icon name={evt.error ? 'alertTriangle' : evt.rejected ? 'x' : 'checkCircle'} size={11} />
            Tool Result — <span className="mono">{evt.name}</span>
            {evt.durationMs != null && <span className="mono muted">{U.formatLatency(evt.durationMs)}</span>}
          </div>
          {evt.rejected ? <i>Rejected by user — execution skipped.</i> : evt.error ? <span>{evt.error}</span> : <pre>{JSON.stringify(evt.result, null, 2)}</pre>}
        </div>
      );
    default:
      return null;
  }
}

function EvalBlock({ evaluation, configSnapshot }) {
  if (!evaluation) return null;
  const h = evaluation.heuristics;
  const cost = U.estimateCost(configSnapshot?.chatProvider, configSnapshot?.chatModel, h.promptTokens, h.completionTokens);
  const overallRagas = U.computeOverallRagas(evaluation.ragas);

  return (
    <div className="msg-block eval" style={{ marginTop: 8 }}>
      <div className="lbl">
        <Icon name="barChart" size={12} /> Evaluation
        {overallRagas != null && <Badge tone={U.scoreTone(overallRagas)}>RAGAS {U.pct(overallRagas)}</Badge>}
      </div>
      <div className="mono" style={{ fontSize: 11.5, color: 'var(--muted)' }}>
        {U.formatLatency(h.latencyMs)} · {h.rounds} round(s) · {U.formatTokens(h.totalTokens)} tok
        {cost != null && <> · est. {U.formatCost(cost)}</>}
        {h.avgRetrievalScore != null && <> · retrieval {h.avgRetrievalScore.toFixed(3)}</>}
      </div>
      {h.savedUsage?.totalTokens != null && (
        <div className="text-green mono" style={{ fontSize: 11, marginTop: 3 }}>
          Cache saved ~{U.formatTokens(h.savedUsage.totalTokens)} tokens
        </div>
      )}
      {evaluation.ragas && !evaluation.ragas.error && !evaluation.ragas.skipped && (
        <div className="eval-metrics" style={{ marginTop: 8, gridTemplateColumns: 'repeat(4, 1fr)' }}>
          <MetricTile v={U.pct(evaluation.ragas.faithfulness)} k="Faithfulness" tone={U.scoreTone(evaluation.ragas.faithfulness)} />
          <MetricTile v={U.pct(evaluation.ragas.answerRelevancy)} k="Relevancy" tone={U.scoreTone(evaluation.ragas.answerRelevancy)} />
          <MetricTile v={U.pct(evaluation.ragas.contextPrecision)} k="Precision" tone={U.scoreTone(evaluation.ragas.contextPrecision)} />
          <MetricTile v={U.pct(evaluation.ragas.contextRecall)} k="Recall" tone={U.scoreTone(evaluation.ragas.contextRecall)} />
        </div>
      )}
      {evaluation.ragas?.skipped && <div className="desc-xs" style={{ marginTop: 4 }}>RAGAS skipped: {evaluation.ragas.reason}</div>}
      {evaluation.ragas?.error && <div className="text-red" style={{ fontSize: 11.5, marginTop: 4 }}>RAGAS error: {evaluation.ragas.error}</div>}
      {evaluation.ragasError && <div className="text-red" style={{ fontSize: 11.5, marginTop: 4 }}>RAGAS error: {evaluation.ragasError}</div>}

      {evaluation.judge && (
        <div style={{ marginTop: 6, fontSize: 12 }}>
          <span className="mono">
            Judge: helpfulness <b className={`text-${U.scoreTone(evaluation.judge.helpfulness, 5)}`}>{evaluation.judge.helpfulness ?? '—'}/5</b>
            {evaluation.judge.groundedness != null && (
              <>, groundedness <b className={`text-${U.scoreTone(evaluation.judge.groundedness, 5)}`}>{evaluation.judge.groundedness}/5</b></>
            )}
          </span>
          {evaluation.judge.notes && <div className="desc" style={{ fontStyle: 'italic', marginTop: 2 }}>{evaluation.judge.notes}</div>}
        </div>
      )}
      {evaluation.judgeError && <div className="text-red" style={{ fontSize: 11.5, marginTop: 4 }}>Judge error: {evaluation.judgeError}</div>}
    </div>
  );
}

// -------------------------------------------------- Right Panel Metrics ----

function MetricTile({ v, k, tone }) {
  return (
    <div className="metric-tile">
      <div className={`v ${tone || ''}`}>{v}</div>
      <div className="k">{k}</div>
    </div>
  );
}

function ScoreBar({ label, value }) {
  const tone = U.scoreTone(value);
  const width = value == null ? 0 : Math.min(100, Math.max(0, Math.round(Number(value) * 100)));
  return (
    <div className="score-bar-row">
      <div className="score-bar-head">
        <span className="muted">{label}</span>
        <span className={`mono text-${tone}`}>{U.pct(value)}</span>
      </div>
      <div className="score-bar-track">
        <div className={`score-bar-fill ${tone}`} style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

function RadialFlowGraph({ flow, currentRound, useRag, useCache, useReranker, onNodeClick }) {
  const steps = FLOW_STEPS.filter((s) => (!s.ragOnly || useRag) && (!s.cacheOnly || useCache) && (!s.rerankOnly || (useRag && useReranker)));
  const size = 340;
  const cx = size / 2;
  const cy = size / 2;
  const hubR = 40;
  const nodeR = 23;
  const spokeR = 114;

  const positions = steps.map((s, i) => {
    const angle = (-90 + (360 / steps.length) * i) * (Math.PI / 180);
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    return {
      ...s,
      x: cx + spokeR * ux,
      y: cy + spokeR * uy,
      x1: cx + ux * hubR,
      y1: cy + uy * hubR,
      x2: cx + spokeR * ux - ux * nodeR,
      y2: cy + spokeR * uy - uy * nodeR,
      status: flow[s.key] || 'idle',
    };
  });

  return (
    <div className="flow-card">
      <h3>
        <span>Agent Loop Graph</span>
        {currentRound ? <span className="round-tag">Round {currentRound}</span> : <span className="round-tag">Idle</span>}
      </h3>
      <div className="radial-svg-wrap">
        <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Agent loop progress radial diagram">
          {positions.map((p) => (
            <line key={p.key} x1={p.x1} y1={p.y1} x2={p.x2} y2={p.y2} className={`radial-spoke ${p.status}`} />
          ))}

          <circle cx={cx} cy={cy} r={hubR} fill="var(--card-elevated)" stroke="var(--border-strong)" strokeWidth="2" />
          <text x={cx} y={cy - 6} textAnchor="middle" fill="var(--muted)" fontSize="10" fontWeight="600">ROUND</text>
          <text x={cx} y={cy + 16} textAnchor="middle" fill="var(--text)" fontSize="22" fontWeight="700" fontFamily="var(--mono)">
            {currentRound || '–'}
          </text>

          {positions.map((p) => (
            <g
              key={p.key}
              className={`radial-node-group ${p.status}`}
              onClick={() => onNodeClick(p.key)}
            >
              <title>{`${p.label}: ${p.status}`}</title>
              {p.status === 'active' && <circle cx={p.x} cy={p.y} r={nodeR + 3} className="radial-pulse" />}
              <circle cx={p.x} cy={p.y} r={nodeR} className="radial-node-circle" />
              <g transform={`translate(${p.x - 9}, ${p.y - 9})`} color={
                p.status === 'done' ? 'var(--green)'
                  : p.status === 'active' ? 'var(--violet)'
                  : p.status === 'error' ? 'var(--red)'
                  : 'var(--muted)'
              }>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  {ICON_PATHS[p.icon]}
                </svg>
              </g>
              {p.status === 'done' && (
                <g transform={`translate(${p.x + nodeR - 6}, ${p.y - nodeR + 6})`}>
                  <circle r="7" fill="var(--green)" />
                  <path d="M-3 0l2 2 4-4" fill="none" stroke="#052010" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </g>
              )}
              {p.status === 'error' && (
                <g transform={`translate(${p.x + nodeR - 6}, ${p.y - nodeR + 6})`}>
                  <circle r="7" fill="var(--red)" />
                  <path d="M-2.5 -2.5l5 5M2.5 -2.5l-5 5" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
                </g>
              )}
              <text x={p.x} y={p.y + nodeR + 13} className="radial-node-text">{p.label}</text>
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}

function TimingBreakdown({ timings }) {
  if (!timings) return null;
  const parts = [
    { key: 'ragMs', label: 'RAG', color: 'var(--cyan)' },
    { key: 'rerankMs', label: 'Rerank', color: '#A78BFA' },
    { key: 'cacheMs', label: 'Cache', color: 'var(--orange)' },
    { key: 'llmMs', label: 'LLM', color: 'var(--violet)' },
    { key: 'toolsMs', label: 'Tools', color: 'var(--info)' },
    { key: 'evalMs', label: 'Eval', color: 'var(--green)' },
  ].filter((p) => (timings[p.key] || 0) > 0);
  const sum = parts.reduce((s, p) => s + timings[p.key], 0);
  if (!sum) return null;

  return (
    <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
      <div className="desc-xs" style={{ marginBottom: 4 }}>Stage Latency Breakdown</div>
      <div className="timing-bar">
        {parts.map((p) => (
          <div
            key={p.key}
            className="timing-seg"
            style={{ width: `${(timings[p.key] / sum) * 100}%`, background: p.color }}
            title={`${p.label}: ${U.formatLatency(timings[p.key])}`}
          />
        ))}
      </div>
      <div className="timing-legend">
        {parts.map((p) => (
          <span key={p.key} className="timing-legend-item">
            <span className="timing-swatch" style={{ background: p.color }} />
            {p.label} {U.formatLatency(timings[p.key])}
          </span>
        ))}
      </div>
    </div>
  );
}

function EvalMetrics({ turn }) {
  const evaluation = turn?.evaluation;
  if (!evaluation) {
    return (
      <div className="flow-card">
        <h3>Evaluation</h3>
        <div className="desc">Run a turn or select a completed turn to inspect metrics.</div>
      </div>
    );
  }
  const h = evaluation.heuristics;
  const cost = U.estimateCost(turn.configSnapshot?.chatProvider, turn.configSnapshot?.chatModel, h.promptTokens, h.completionTokens);
  const overallRagas = U.computeOverallRagas(evaluation.ragas);

  return (
    <div className="flow-card">
      <h3>
        <span>Evaluation {turn ? `(#${turn.index + 1})` : ''}</span>
        {overallRagas != null && <span className={`round-tag ${U.scoreTone(overallRagas) === 'green' ? 'green' : 'cyan'}`}>RAGAS {U.pct(overallRagas)}</span>}
      </h3>
      <div className="eval-metrics">
        <MetricTile v={U.formatLatency(h.latencyMs)} k="Latency" />
        <MetricTile v={h.rounds} k="Rounds" />
        <MetricTile v={U.formatTokens(h.totalTokens)} k="Tokens" />
        <MetricTile v={U.formatCost(cost)} k="Est. Cost" />
        {evaluation.judge && (
          <>
            <MetricTile v={`${evaluation.judge.helpfulness ?? '—'}/5`} k="Judge: Helpful" tone={U.scoreTone(evaluation.judge.helpfulness, 5)} />
            <MetricTile v={`${evaluation.judge.groundedness ?? '—'}/5`} k="Judge: Grounded" tone={U.scoreTone(evaluation.judge.groundedness, 5)} />
          </>
        )}
      </div>

      {evaluation.ragas && !evaluation.ragas.error && !evaluation.ragas.skipped && (
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
          <ScoreBar label="Faithfulness" value={evaluation.ragas.faithfulness} />
          <ScoreBar label="Answer Relevancy" value={evaluation.ragas.answerRelevancy} />
          <ScoreBar label="Context Precision" value={evaluation.ragas.contextPrecision} />
          <ScoreBar label="Context Recall" value={evaluation.ragas.contextRecall} />
        </div>
      )}

      <TimingBreakdown timings={h.timings} />
    </div>
  );
}

// ------------------------------------------------- Bottom Viz Components ---

function RealEmbeddingSparkline({ preview, dimensions, norm }) {
  if (!Array.isArray(preview) || !preview.length) {
    return <div className="desc-xs" style={{ padding: '12px 0' }}>Waiting for embedding vector...</div>;
  }
  const maxAbs = Math.max(0.0001, ...preview.map((v) => Math.abs(v)));
  return (
    <div>
      <div className="sparkline-signed" title="First 32 components of the real embedding vector (signed)">
        <div className="sparkline-zero" />
        {preview.map((v, i) => {
          const hPct = (Math.abs(v) / maxAbs) * 46;
          return (
            <div className="sparkline-col" key={i} title={`dim[${i}] = ${v}`}>
              <div className={v >= 0 ? 'sparkline-bar-pos' : 'sparkline-bar-neg'} style={{ height: `${hPct}%` }} />
            </div>
          );
        })}
      </div>
      <div className="desc-xs mono" style={{ marginTop: 5 }}>
        dims: {dimensions} · L2 norm: {norm ?? '—'} · showing first {preview.length} values
      </div>
    </div>
  );
}

function IngestVisualizer({ ingest, nav }) {
  const [showAllChunks, setShowAllChunks] = useState(false);
  if (!ingest) {
    return (
      <div className="flow-card">
        <h3><span><Icon name="package" size={14} /> Ingestion Pipeline</span></h3>
        <div className="desc">Ingest a document from the RAG tab to visualize chunking, real embedding vectors, and storage.</div>
      </div>
    );
  }
  const has = (type) => ingest.timeline.some((e) => e.type === type);
  const errEvt = ingest.timeline.find((e) => e.type === 'rag_ingest_error');
  const embeddedEvt = ingest.timeline.find((e) => e.type === 'rag_embedded');
  const chunkFailed = Boolean(errEvt && !has('rag_chunked'));
  const embedFailed = Boolean(errEvt && has('rag_chunked') && !has('rag_embedded'));
  const storeFailed = Boolean(errEvt && has('rag_embedded') && !has('rag_stored'));
  const realChunks = ingest.chunksAdded;
  const fallbackChunks = U.chunkPreviewFromText(ingest.text, ingest.chunkSize || 500, ingest.overlap || 80, showAllChunks ? 20 : 3);
  const displayChunks = (realChunks || fallbackChunks).slice(0, showAllChunks ? 20 : 3);

  return (
    <div className="flow-card">
      <h3>
        <span><Icon name="package" size={14} /> Ingestion Pipeline — <span className="mono">{ingest.sourceName}</span></span>
        {nav}
      </h3>
      {errEvt && <div className="msg-block error" style={{ marginBottom: 10 }}>Ingest failed: {errEvt.message}</div>}
      <div className="ingest-viz-grid">
        <div className={`ingest-viz-stage ${has('rag_ingest_start') ? 'done' : 'idle'}`}>
          <div className="ingest-viz-head"><Icon name="fileText" size={13} /> Raw Text <span className="desc">{ingest.text.length} chars</span></div>
          <div className="raw-text-box">{ingest.text.slice(0, 1200)}{ingest.text.length > 1200 ? '\n...' : ''}</div>
        </div>
        <div className="ingest-viz-arrow"><Icon name="chevronRight" size={16} /></div>
        <div className={`ingest-viz-stage ${chunkFailed ? 'error' : has('rag_chunked') ? 'done' : 'idle'}`}>
          <div className="ingest-viz-head">
            <Icon name="scissors" size={13} /> Chunking
            <span className="desc">{ingest.chunkCount ?? '...'} chunks · {ingest.strategy || 'fixed'} ({ingest.chunkSize}/{ingest.overlap})</span>
          </div>
          {displayChunks.map((c, i) => {
            const t = typeof c === 'string' ? c : c.text;
            return <div key={i} className={`chunk-preview chunk-tone-${i % 3}`}>{t.slice(0, 90)}{t.length > 90 ? '...' : ''}</div>;
          })}
          {(realChunks?.length || 0) > 3 && (
            <button type="button" className="link-btn" style={{ marginTop: 6, fontSize: 10.5 }} onClick={() => setShowAllChunks((v) => !v)}>
              {showAllChunks ? 'Show fewer' : `Show all (${Math.min(20, realChunks.length)})`}
            </button>
          )}
        </div>
        <div className="ingest-viz-arrow"><Icon name="chevronRight" size={16} /></div>
        <div className={`ingest-viz-stage ${embedFailed ? 'error' : has('rag_embedded') ? 'done' : 'idle'}`}>
          <div className="ingest-viz-head"><Icon name="layers" size={13} /> Embedding <span className="desc">{ingest.embedProvider}/{ingest.embedModel}</span></div>
          <RealEmbeddingSparkline
            preview={embeddedEvt?.embeddingPreview}
            dimensions={embeddedEvt?.dimensions}
            norm={embeddedEvt?.norm}
          />
        </div>
        <div className="ingest-viz-arrow"><Icon name="chevronRight" size={16} /></div>
        <div className={`ingest-viz-stage ${storeFailed ? 'error' : has('rag_stored') ? 'done' : 'idle'}`}>
          <div className="ingest-viz-head"><Icon name="database" size={13} /> Vector Store <span className="desc">{ingest.totalDocs ?? '...'} rows</span></div>
          <div>
            <span className="index-badge">{ingest.storeMode === 'local' ? 'Cosine (local)' : 'HNSW (pgvector)'}</span>
            <span className="index-badge orange">{ingest.storeMode === 'local' ? 'BM25 (local)' : 'GIN (tsvector)'}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function SwimlaneDiagram({ participants, events, title, nav }) {
  const [selectedEvent, setSelectedEvent] = useState(null);
  useEffect(() => setSelectedEvent(null), [events.length]);

  if (!events || !events.length) {
    return (
      <div className="flow-card swimlane-card">
        <h3><span>{title}</span>{nav}</h3>
        <div className="desc">Send a message to inspect the chronological execution sequence.</div>
      </div>
    );
  }
  const colWidth = 176;
  const margin = colWidth / 2 + 12;
  const width = Math.max(580, (participants.length - 1) * colWidth + margin * 2);
  const rowHeight = 38;
  const top = 46;
  const height = top + events.length * rowHeight + 16;
  const xFor = (name) => {
    const i = participants.indexOf(name);
    if (i < 0) return margin;
    const usable = width - margin * 2;
    return margin + (participants.length === 1 ? usable / 2 : (usable / (participants.length - 1)) * i);
  };

  return (
    <div className="flow-card swimlane-card">
      <h3><span>{title}</span>{nav}</h3>
      <div className="swimlane-scroll">
        <svg className="swimlane-svg" width={width} height={height}>
          <defs>
            <marker id="swim-arrow-call" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
              <path d="M0,0 L8,4 L0,8 Z" fill="var(--violet)" />
            </marker>
            <marker id="swim-arrow-warn" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
              <path d="M0,0 L8,4 L0,8 Z" fill="var(--orange)" />
            </marker>
            <marker id="swim-arrow-error" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
              <path d="M0,0 L8,4 L0,8 Z" fill="var(--red)" />
            </marker>
          </defs>
          {participants.map((p) => (
            <g key={p}>
              <line x1={xFor(p)} y1={top - 8} x2={xFor(p)} y2={height - 6} className="lifeline" />
              <foreignObject x={xFor(p) - colWidth / 2 + 6} y={0} width={colWidth - 12} height={top - 10}>
                <div className="swim-participant">{p}</div>
              </foreignObject>
            </g>
          ))}
          {events.map((e, i) => {
            const y = top + i * rowHeight + rowHeight / 2;
            if (e.kind === 'divider') {
              return (
                <g key={i}>
                  <line x1={12} y1={y} x2={width - 12} y2={y} className="swim-divider-line" />
                  <rect x={width / 2 - 44} y={y - 9} width={88} height={18} rx={9} className="swim-divider-badge" />
                  <text x={width / 2} y={y + 3.5} textAnchor="middle" className="swim-divider-text">{e.label}</text>
                </g>
              );
            }
            const groupClass = e.kind === 'error' ? 'swim-error' : e.kind === 'warn' ? 'swim-warn' : e.kind === 'self' ? 'swim-self' : 'swim-call';
            if (e.from === e.to) {
              const x = xFor(e.from);
              const flipLeft = x + 44 + colWidth > width;
              return (
                <g key={i} className={`${groupClass} swim-row-hit`} onClick={() => setSelectedEvent(e.rawEvent)}>
                  <rect x={flipLeft ? x - 40 : x + 8} y={y - 8} width={32} height={16} rx={8} className="swim-self-box" />
                  <text x={flipLeft ? x - 24 : x + 24} y={y + 3} textAnchor="middle" className="swim-self-text">...</text>
                  <foreignObject x={flipLeft ? Math.max(4, x - 44 - colWidth) : x + 44} y={y - 10} width={colWidth} height={20}>
                    <div className="swim-label" style={{ textAlign: flipLeft ? 'right' : 'left' }}>{e.label}</div>
                  </foreignObject>
                </g>
              );
            }
            const x1 = xFor(e.from);
            const x2 = xFor(e.to);
            const marker = e.kind === 'error' ? 'url(#swim-arrow-error)' : e.kind === 'warn' ? 'url(#swim-arrow-warn)' : 'url(#swim-arrow-call)';
            return (
              <g key={i} className={`${groupClass} swim-row-hit`} onClick={() => setSelectedEvent(e.rawEvent)}>
                <line x1={x1} y1={y} x2={x2} y2={y} markerEnd={marker} className="swim-arrow-line" />
                <foreignObject x={Math.min(x1, x2) + 4} y={y - 18} width={Math.max(40, Math.abs(x2 - x1) - 8)} height={16}>
                  <div className="swim-label">{e.label}</div>
                </foreignObject>
              </g>
            );
          })}
        </svg>
      </div>
      {selectedEvent && (
        <div style={{ marginTop: 10 }}>
          <div className="sidebar-section-head" style={{ marginBottom: 4 }}>
            <span className="mono desc-xs">Inspector: <b>{selectedEvent.type}</b></span>
            <button type="button" className="link-btn" onClick={() => setSelectedEvent(null)}>Close</button>
          </div>
          <pre className="raw-json" style={{ marginTop: 0 }}>{JSON.stringify(selectedEvent, null, 2)}</pre>
        </div>
      )}
    </div>
  );
}

function TurnSequenceDiagram({ turn, nav }) {
  const { participants, events } = useMemo(() => U.timelineToSequence(turn?.timeline || []), [turn?.timeline]);
  return (
    <SwimlaneDiagram
      participants={participants}
      events={events}
      title={<><Icon name="gitBranch" size={14} /> Agent Turn Sequence {turn ? `(Turn #${turn.index + 1})` : ''}</>}
      nav={nav}
    />
  );
}

function DeltaBadge({ a, b, lowerIsBetter = false, format = (v) => String(v) }) {
  if (a == null || b == null || !Number.isFinite(Number(a)) || !Number.isFinite(Number(b))) return null;
  const diff = Number(b) - Number(a);
  if (Math.abs(diff) < 1e-6) return <span className="badge off">0</span>;
  const improved = lowerIsBetter ? diff < 0 : diff > 0;
  const sign = diff > 0 ? '+' : '';
  return <span className={`badge ${improved ? 'green' : 'red'}`}>{sign}{format(diff)}</span>;
}

function CompareTab({ turns }) {
  const [baseIdx, setBaseIdx] = useState(0);
  const [candIdx, setCandIdx] = useState(Math.max(0, turns.length - 1));

  useEffect(() => {
    if (turns.length >= 2) {
      setCandIdx(turns.length - 1);
      if (baseIdx >= turns.length) setBaseIdx(0);
    }
  }, [turns.length]);

  if (turns.length < 2) {
    return (
      <div className="flow-card">
        <h3><span><Icon name="gitCompare" size={14} /> Experiment Compare</span></h3>
        <div className="desc">Run at least 2 turns (e.g. RAG off vs on, fixed vs recursive, reranker off vs on) to compare metrics and deltas side by side.</div>
      </div>
    );
  }

  const base = turns[baseIdx] || turns[0];
  const cand = turns[candIdx] || turns[turns.length - 1];
  const bh = base.evaluation?.heuristics || {};
  const ch = cand.evaluation?.heuristics || {};
  const bCost = U.estimateCost(base.configSnapshot?.chatProvider, base.configSnapshot?.chatModel, bh.promptTokens, bh.completionTokens);
  const cCost = U.estimateCost(cand.configSnapshot?.chatProvider, cand.configSnapshot?.chatModel, ch.promptTokens, ch.completionTokens);
  const bRagas = U.computeOverallRagas(base.evaluation?.ragas);
  const cRagas = U.computeOverallRagas(cand.evaluation?.ragas);

  return (
    <div className="flow-card">
      <h3><span><Icon name="gitCompare" size={14} /> Experiment Compare</span></h3>
      <div className="compare-grid">
        <div className="field" style={{ marginBottom: 0 }}>
          <label>Baseline</label>
          <select value={baseIdx} onChange={(e) => setBaseIdx(Number(e.target.value))}>
            {turns.map((t, i) => <option key={t.id} value={i}>#{i + 1}: {t.userInput.slice(0, 48)}</option>)}
          </select>
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label>Candidate</label>
          <select value={candIdx} onChange={(e) => setCandIdx(Number(e.target.value))}>
            {turns.map((t, i) => <option key={t.id} value={i}>#{i + 1}: {t.userInput.slice(0, 48)}</option>)}
          </select>
        </div>
      </div>

      <table className="data-table">
        <thead>
          <tr><th>Metric</th><th>Baseline (#{baseIdx + 1})</th><th>Candidate (#{candIdx + 1})</th><th>Delta</th></tr>
        </thead>
        <tbody className="mono">
          <tr>
            <td>Model</td>
            <td>{base.configSnapshot?.chatProvider}/{base.configSnapshot?.chatModel}</td>
            <td>{cand.configSnapshot?.chatProvider}/{cand.configSnapshot?.chatModel}</td>
            <td>—</td>
          </tr>
          <tr>
            <td>Pipeline</td>
            <td>{base.configSnapshot?.useRag ? `RAG(k=${base.configSnapshot.ragTopK})${base.configSnapshot.useReranker ? '+rerank' : ''}` : 'no-RAG'}</td>
            <td>{cand.configSnapshot?.useRag ? `RAG(k=${cand.configSnapshot.ragTopK})${cand.configSnapshot.useReranker ? '+rerank' : ''}` : 'no-RAG'}</td>
            <td>—</td>
          </tr>
          <tr>
            <td>Latency</td>
            <td>{U.formatLatency(bh.latencyMs)}</td>
            <td>{U.formatLatency(ch.latencyMs)}</td>
            <td><DeltaBadge a={bh.latencyMs} b={ch.latencyMs} lowerIsBetter format={(d) => `${Math.round(d)}ms`} /></td>
          </tr>
          <tr>
            <td>Tokens</td>
            <td>{U.formatTokens(bh.totalTokens)}</td>
            <td>{U.formatTokens(ch.totalTokens)}</td>
            <td><DeltaBadge a={bh.totalTokens} b={ch.totalTokens} lowerIsBetter format={(d) => `${Math.round(d)}`} /></td>
          </tr>
          <tr>
            <td>Est. Cost</td>
            <td>{U.formatCost(bCost)}</td>
            <td>{U.formatCost(cCost)}</td>
            <td><DeltaBadge a={bCost} b={cCost} lowerIsBetter format={(d) => `$${d.toFixed(4)}`} /></td>
          </tr>
          <tr>
            <td>RAGAS Overall</td>
            <td>{U.pct(bRagas)}</td>
            <td>{U.pct(cRagas)}</td>
            <td><DeltaBadge a={bRagas} b={cRagas} format={(d) => `${Math.round(d * 100)}%`} /></td>
          </tr>
          <tr>
            <td>Judge Helpful</td>
            <td>{base.evaluation?.judge?.helpfulness ?? '—'}/5</td>
            <td>{cand.evaluation?.judge?.helpfulness ?? '—'}/5</td>
            <td><DeltaBadge a={base.evaluation?.judge?.helpfulness} b={cand.evaluation?.judge?.helpfulness} format={(d) => d.toFixed(1)} /></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function EventTraceTab({ turn }) {
  const [filter, setFilter] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(null);
  const timeline = turn?.timeline || [];

  const filtered = timeline
    .map((evt, idx) => ({ evt, idx }))
    .filter(({ evt }) => !filter.trim() || String(evt.type || '').toLowerCase().includes(filter.toLowerCase()));

  const exportJson = () => {
    if (!turn) return;
    const blob = new Blob([JSON.stringify(turn, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `agentviz-trace-turn-${turn.index + 1}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flow-card">
      <h3>
        <span><Icon name="terminal" size={14} /> Event Trace ({timeline.length} events)</span>
        {turn && (
          <button type="button" className="small-btn" onClick={exportJson}>
            <Icon name="download" size={12} /> Export JSON
          </button>
        )}
      </h3>
      {!turn ? (
        <div className="desc">No turn selected.</div>
      ) : (
        <>
          <div className="trace-filters">
            <input placeholder="Filter event type (e.g. tool_, rag_, llm_)..." value={filter} onChange={(e) => setFilter(e.target.value)} style={{ flex: 1, minWidth: 200 }} className="mono" />
            <span className="desc-xs mono">{filtered.length} shown</span>
          </div>
          <table className="data-table">
            <thead><tr><th>#</th><th>Event Type</th><th>Round</th><th>Duration</th><th>Summary</th></tr></thead>
            <tbody className="mono">
              {filtered.map(({ evt, idx }) => (
                <tr key={idx} className={`trace-row ${selectedIdx === idx ? 'active' : ''}`} onClick={() => setSelectedIdx(selectedIdx === idx ? null : idx)}>
                  <td className="muted">{idx + 1}</td>
                  <td><Badge tone={/error|fatal/.test(evt.type) ? 'red' : /rag|rerank/.test(evt.type) ? 'cyan' : /tool/.test(evt.type) ? 'info' : /cache/.test(evt.type) ? 'orange' : /eval/.test(evt.type) ? 'green' : 'violet'}>{evt.type}</Badge></td>
                  <td>{evt.round ?? '—'}</td>
                  <td>{evt.durationMs != null ? U.formatLatency(evt.durationMs) : '—'}</td>
                  <td style={{ maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {evt.name || evt.message || (evt.content ? String(evt.content).slice(0, 60) : '') || (evt.query ? evt.query.slice(0, 60) : '')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {selectedIdx != null && timeline[selectedIdx] && (
            <pre className="raw-json">{JSON.stringify(timeline[selectedIdx], null, 2)}</pre>
          )}
        </>
      )}
    </div>
  );
}

function HistoryNav({ index, total, onPrev, onNext }) {
  if (total <= 1) return null;
  return (
    <span className="viz-history-nav">
      <button type="button" className="small-btn" disabled={index <= 0} onClick={onPrev}>Prev</button>
      <span>{index + 1} / {total}</span>
      <button type="button" className="small-btn" disabled={index >= total - 1} onClick={onNext}>Next</button>
    </span>
  );
}

// ------------------------------------------------------------- Golden Set ---

function GoldenSetModal({ entries, onAdd, onUpdate, onDelete, onUse, onRunAll, onClose }) {
  const [editingId, setEditingId] = useState(null);
  const [question, setQuestion] = useState('');
  const [referenceAnswer, setReferenceAnswer] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [sourceText, setSourceText] = useState('');
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [usingId, setUsingId] = useState(null);
  const [benchRunning, setBenchRunning] = useState(false);
  const [benchResults, setBenchResults] = useState([]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const resetForm = () => {
    setEditingId(null); setQuestion(''); setReferenceAnswer(''); setSourceName(''); setSourceText(''); setNotes(''); setErr('');
  };

  const startEdit = (e) => {
    setEditingId(e.id);
    setQuestion(e.question);
    setReferenceAnswer(e.referenceAnswer);
    setSourceName(e.sourceName || '');
    setSourceText(e.sourceText || '');
    setNotes(e.notes || '');
    setErr('');
  };

  const submit = async () => {
    if (!question.trim() || !referenceAnswer.trim()) return;
    setBusy(true);
    setErr('');
    try {
      const payload = {
        question: question.trim(),
        referenceAnswer: referenceAnswer.trim(),
        sourceName: sourceName.trim() || null,
        sourceText: sourceText.trim() || null,
        notes: notes.trim() || null,
      };
      if (editingId != null) await onUpdate(editingId, payload);
      else await onAdd(payload);
      resetForm();
    } catch (e) {
      setErr(e.message);
    }
    setBusy(false);
  };

  const handleUse = async (entry) => {
    setUsingId(entry.id);
    setErr('');
    try {
      await onUse(entry);
    } catch (e) {
      setErr(`[#${entry.id}] ${e.message}`);
    }
    setUsingId(null);
  };

  const handleRunAll = async () => {
    if (!entries.length || benchRunning) return;
    setBenchRunning(true);
    setBenchResults([]);
    setErr('');
    try {
      await onRunAll(entries, (row) => setBenchResults((prev) => [...prev, row]));
    } catch (e) {
      setErr(e.message);
    }
    setBenchRunning(false);
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Golden Set">
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 680 }}>
        <div className="sidebar-section-head" style={{ marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}><Icon name="clipboardList" size={16} /> Golden Set ({entries.length})</h3>
          <button type="button" className="small-btn primary" disabled={!entries.length || benchRunning} onClick={handleRunAll}>
            <Icon name="play" size={11} /> {benchRunning ? 'Running Benchmark...' : 'Run All (Benchmark)'}
          </button>
        </div>

        <div className="desc" style={{ marginBottom: 10 }}>
          Repeatable Q&amp;A evaluation dataset. Click "Use" to load into the playground, or "Run All" to benchmark every entry sequentially.
        </div>

        {benchResults.length > 0 && (
          <div className="panel-card" style={{ background: 'var(--bg)' }}>
            <div className="desc-xs" style={{ marginBottom: 6 }}>Benchmark Results ({benchResults.length}/{entries.length})</div>
            <table className="data-table">
              <thead><tr><th>Question</th><th>Status</th><th>Latency</th><th>Helpful</th><th>RAGAS</th></tr></thead>
              <tbody className="mono">
                {benchResults.map((r) => (
                  <tr key={r.id}>
                    <td style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.question}</td>
                    <td><Badge tone={r.error ? 'red' : 'green'}>{r.error ? 'error' : 'ok'}</Badge></td>
                    <td>{U.formatLatency(r.latencyMs)}</td>
                    <td>{r.helpfulness ?? '—'}</td>
                    <td>{U.pct(r.overallRagas)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="panel-card">
          <div className="field">
            <label>Question</label>
            <textarea rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="e.g. Kapan tunjangan internet tidak berlaku?" />
          </div>
          <div className="field">
            <label>Reference answer (ground truth)</label>
            <textarea rows={2} value={referenceAnswer} onChange={(e) => setReferenceAnswer(e.target.value)} placeholder="Expected answer for Context Recall scoring" />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div className="field">
              <label>Source doc name (optional)</label>
              <input value={sourceName} onChange={(e) => setSourceName(e.target.value)} placeholder="sample-kebijakan-hr" className="mono" />
            </div>
            <div className="field">
              <label>Notes (optional)</label>
              <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. edge case" />
            </div>
          </div>
          <div className="field">
            <label>Source doc text (optional, auto-ingested on Use)</label>
            <textarea rows={2} value={sourceText} onChange={(e) => setSourceText(e.target.value)} placeholder="Paste source text if this entry depends on a specific document..." />
          </div>
          {err && <div className="text-red" style={{ fontSize: 12, marginBottom: 6 }}>{err}</div>}
          <div className="btn-row" style={{ justifyContent: 'flex-start' }}>
            <button type="button" className="btn approve" disabled={busy || !question.trim() || !referenceAnswer.trim()} onClick={submit}>
              {editingId != null ? 'Save Changes' : '+ Add Entry'}
            </button>
            {editingId != null && <button type="button" className="btn secondary" onClick={resetForm}>Cancel Edit</button>}
          </div>
        </div>

        {entries.length === 0 && <div className="desc">No golden entries yet. Add one above or click "Save to golden set" on any completed answer.</div>}
        {entries.map((e) => (
          <div className="panel-card" key={e.id}>
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>{e.question}</div>
            <div className="desc" style={{ marginTop: 4 }}>{e.referenceAnswer}</div>
            <div className="desc-xs mono" style={{ marginTop: 4 }}>
              #{e.id}{e.sourceName ? ` · source: ${e.sourceName}` : ''}{e.notes ? ` · ${e.notes}` : ''}
            </div>
            <div className="btn-row">
              <button type="button" className="small-btn primary" disabled={usingId === e.id} onClick={() => handleUse(e)}>
                {usingId === e.id ? 'Ingesting...' : 'Use'}
              </button>
              <button type="button" className="small-btn" onClick={() => startEdit(e)}><Icon name="edit" size={11} /> Edit</button>
              <button type="button" className="small-btn danger" onClick={() => { if (editingId === e.id) resetForm(); onDelete(e.id); }}><Icon name="trash" size={11} /> Delete</button>
            </div>
          </div>
        ))}

        <div className="btn-row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
          <button type="button" className="btn secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// -------------------------------------------------------- Command Palette ---

function CommandPalette({ actions, onClose }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? actions.filter((a) => a.label.toLowerCase().includes(q) || (a.hint || '').toLowerCase().includes(q)) : actions;
  }, [actions, query]);

  useEffect(() => setActive(0), [query]);

  const onKeyDown = (e) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(filtered.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter' && filtered[active]) {
      e.preventDefault();
      filtered[active].run();
      onClose();
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Command palette">
      <div className="modal cmdk-modal" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="cmdk-input"
          placeholder="Type a command or search AgentVizLab..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="cmdk-list">
          {filtered.length === 0 && <div className="desc" style={{ padding: 14, textAlign: 'center' }}>No matching commands.</div>}
          {filtered.map((a, i) => (
            <button
              key={a.id}
              type="button"
              className={`cmdk-item ${i === active ? 'active' : ''}`}
              onClick={() => { a.run(); onClose(); }}
            >
              <span className="cmdk-item-left"><Icon name={a.icon} size={13} /> {a.label}</span>
              {a.hint && <span className="kbd">{a.hint}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------- App ---

function App() {
  const saved = useMemo(() => loadPrefs(), []);
  const [meta, setMeta] = useState({ providers: ['openai', 'anthropic', 'ollama', 'google'], defaultModels: {}, configuredProviders: {}, defaultJudge: {} });
  const [health, setHealth] = useState(null);
  const [showHealth, setShowHealth] = useState(false);

  const [chatProvider, setChatProvider] = useState(saved.chatProvider || 'ollama');
  const [chatModel, setChatModel] = useState(saved.chatModel || '');
  const [apiKeys, setApiKeys] = useState({ openai: '', anthropic: '', google: '' }); // NEVER persisted in localStorage
  const [showSecret, setShowSecret] = useState(false);
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(saved.ollamaBaseUrl || 'http://localhost:11434');

  const [embedProvider, setEmbedProvider] = useState(saved.embedProvider || 'ollama');
  const [embedModel, setEmbedModel] = useState(saved.embedModel || '');
  const [useRag, setUseRag] = useState(Boolean(saved.useRag));
  const [ragTopK, setRagTopK] = useState(saved.ragTopK ?? 3);
  const [useReranker, setUseReranker] = useState(Boolean(saved.useReranker));
  const [autoApprove, setAutoApprove] = useState(Boolean(saved.autoApprove));
  const [maxRounds, setMaxRounds] = useState(saved.maxRounds ?? 6);
  const [runEval, setRunEval] = useState(saved.runEval ?? true);
  const [useSemanticCache, setUseSemanticCache] = useState(Boolean(saved.useSemanticCache));
  const [semanticCacheThreshold, setSemanticCacheThreshold] = useState(saved.semanticCacheThreshold ?? 0.93);
  const [systemPrompt, setSystemPrompt] = useState(saved.systemPrompt || '');
  const [temperature, setTemperature] = useState(saved.temperature ?? 0.2);
  const [maxTokens, setMaxTokens] = useState(saved.maxTokens ?? 2048);
  const [useCustomJudge, setUseCustomJudge] = useState(Boolean(saved.useCustomJudge));
  const [judgeProvider, setJudgeProvider] = useState(saved.judgeProvider || 'openai');
  const [judgeModel, setJudgeModel] = useState(saved.judgeModel || '');
  const [referenceAnswer, setReferenceAnswer] = useState('');

  const [sidebarTab, setSidebarTab] = useState('tools'); // 'tools' | 'rag' | 'config'
  const [tools, setTools] = useState([]);
  const [enabledTools, setEnabledTools] = useState([]);
  const [ragDocs, setRagDocs] = useState([]);
  const [ragSources, setRagSources] = useState([]);
  const [cacheStats, setCacheStats] = useState(null);
  const [goldenEntries, setGoldenEntries] = useState([]);
  const [showGoldenModal, setShowGoldenModal] = useState(false);
  const [showCmdk, setShowCmdk] = useState(false);
  const [savedGoldenTurnIds, setSavedGoldenTurnIds] = useState(() => new Set());
  const [ingestHistory, setIngestHistory] = useState([]);
  const [ingestVizIndex, setIngestVizIndex] = useState(null);

  const [turns, setTurns] = useState([]);
  const [selectedTurnId, setSelectedTurnId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState('');
  const [toasts, setToasts] = useState([]);

  const logRef = useRef(null);
  const composerRef = useRef(null);
  const abortRef = useRef(null);
  const turnSeqRef = useRef(0);
  const toastSeqRef = useRef(0);

  const [vizCollapsed, setVizCollapsed] = useState(true);
  const [vizTab, setVizTab] = useState('turn'); // 'turn' | 'ingest' | 'compare' | 'trace'
  const [vizHeight, setVizHeight] = useState(() => U.clampNumber(saved.vizHeight || 380, 180, 760, 380));
  const vizHeightRef = useRef(vizHeight);

  const notify = useCallback((message, tone = 'info') => {
    const id = ++toastSeqRef.current;
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  // Persist non-sensitive preferences.
  useEffect(() => {
    savePrefs({
      chatProvider, chatModel, embedProvider, embedModel, ollamaBaseUrl,
      useRag, ragTopK, useReranker, autoApprove, maxRounds, runEval,
      useSemanticCache, semanticCacheThreshold, systemPrompt, temperature, maxTokens,
      useCustomJudge, judgeProvider, judgeModel, vizHeight,
    });
  }, [
    chatProvider, chatModel, embedProvider, embedModel, ollamaBaseUrl,
    useRag, ragTopK, useReranker, autoApprove, maxRounds, runEval,
    useSemanticCache, semanticCacheThreshold, systemPrompt, temperature, maxTokens,
    useCustomJudge, judgeProvider, judgeModel, vizHeight,
  ]);

  // Global Cmd+K / Ctrl+K shortcut for Command Palette
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowCmdk((v) => !v);
      } else if (e.key === 'Escape' && showHealth) {
        setShowHealth(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showHealth]);

  const refreshHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/health');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setHealth(await res.json());
    } catch (e) {
      notify(`Health check failed: ${e.message}`, 'error');
    }
  }, [notify]);

  const refreshCacheStats = useCallback(async () => {
    try {
      const res = await fetch('/api/cache/stats');
      if (res.ok) setCacheStats(await res.json());
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetch('/api/meta')
      .then((r) => r.json())
      .then((m) => {
        setMeta(m);
        setHealth(m.health || null);
        setTools(m.tools || []);
        setEnabledTools((m.tools || []).map((t) => t.name));
        setRagDocs(m.ragDocs || []);
        setRagSources(m.ragSources || []);
        setGoldenEntries(m.goldenSet || []);
        setCacheStats(m.cacheStats || null);
        setChatModel((prev) => prev || m.defaultModels?.[chatProvider]?.chat || '');
        setEmbedModel((prev) => prev || m.defaultModels?.[embedProvider]?.embed || '');
        setJudgeModel((prev) => prev || m.defaultJudge?.model || m.defaultModels?.[judgeProvider]?.chat || '');
      })
      .catch((e) => notify(`Failed to load /api/meta: ${e.message}`, 'error'));
  }, []);

  const prevChatProviderRef = useRef(chatProvider);
  useEffect(() => {
    if (prevChatProviderRef.current !== chatProvider) {
      prevChatProviderRef.current = chatProvider;
      setChatModel(meta.defaultModels?.[chatProvider]?.chat || '');
    }
  }, [chatProvider, meta.defaultModels]);

  const prevEmbedProviderRef = useRef(embedProvider);
  useEffect(() => {
    if (prevEmbedProviderRef.current !== embedProvider) {
      prevEmbedProviderRef.current = embedProvider;
      setEmbedModel(meta.defaultModels?.[embedProvider]?.embed || '');
    }
  }, [embedProvider, meta.defaultModels]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [turns]);

  useEffect(() => {
    if (!composerRef.current) return;
    composerRef.current.style.height = 'auto';
    composerRef.current.style.height = `${Math.min(150, composerRef.current.scrollHeight)}px`;
  }, [input]);

  const startVizResize = (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = vizHeightRef.current;
    const onMove = (ev) => {
      const next = Math.min(760, Math.max(180, startHeight + (startY - ev.clientY)));
      vizHeightRef.current = next;
      setVizHeight(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const chatConfig = chatProvider === 'ollama' ? { baseUrl: ollamaBaseUrl } : { apiKey: apiKeys[chatProvider] };
  const embedConfig = embedProvider === 'ollama' ? { baseUrl: ollamaBaseUrl } : { apiKey: apiKeys[embedProvider] };

  const activeTurnIndex = useMemo(() => {
    if (!turns.length) return -1;
    if (selectedTurnId) {
      const found = turns.findIndex((t) => t.id === selectedTurnId);
      if (found >= 0) return found;
    }
    return turns.length - 1;
  }, [turns, selectedTurnId]);

  const activeTurn = activeTurnIndex >= 0 ? { ...turns[activeTurnIndex], index: activeTurnIndex } : null;
  const flow = useMemo(() => computeFlowFromTurn(activeTurn, useRag, useSemanticCache, useReranker), [activeTurn, useRag, useSemanticCache, useReranker]);
  const activeRound = activeTurn?.roundOrder?.length ? activeTurn.roundOrder[activeTurn.roundOrder.length - 1] : 0;

  // --- Tool actions ---
  const toggleTool = (name) => {
    setEnabledTools((prev) => (prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]));
  };

  const saveTool = async (tool, isEdit) => {
    const url = isEdit ? `/api/tools/${encodeURIComponent(tool.name)}` : '/api/tools';
    const res = await fetch(url, {
      method: isEdit ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tool),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setTools(data);
    if (!isEdit) setEnabledTools((prev) => (prev.includes(tool.name) ? prev : [...prev, tool.name]));
  };

  const removeTool = async (name) => {
    const res = await fetch(`/api/tools/${encodeURIComponent(name)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) return notify(data.error || `Failed to remove tool`, 'error');
    setTools(data);
    setEnabledTools((prev) => prev.filter((n) => n !== name));
    notify(`Removed tool "${name}"`, 'success');
  };

  // --- RAG actions ---
  const ingestRag = async ({ text, sourceName, strategy, chunkSize, overlap }, onEvent) => {
    let finalDocs = null;
    let finalSources = null;
    let storeMode = health?.storage?.mode || 'local';
    const resolvedSourceName = sourceName || 'pasted-text';
    setVizCollapsed(false);
    setVizTab('ingest');
    setIngestVizIndex(null);
    setIngestHistory((h) => [...h, {
      text, sourceName: resolvedSourceName, timeline: [], chunkCount: null, embedProvider, embedModel,
      totalDocs: null, strategy, chunkSize, overlap, chunksAdded: null, storeMode,
    }]);

    await streamNdjson(
      '/api/rag/ingest',
      { text, sourceName: resolvedSourceName, embedProvider, embedModel, embedConfig, strategy, chunkSize, overlap },
      (evt) => {
        onEvent(evt);
        if (evt.mode) storeMode = evt.mode;
        setIngestHistory((h) => {
          if (!h.length) return h;
          const copy = [...h];
          const last = copy[copy.length - 1];
          copy[copy.length - 1] = {
            ...last,
            storeMode: evt.mode || last.storeMode,
            timeline: [...last.timeline, evt],
            chunkCount: evt.type === 'rag_chunked' ? evt.chunkCount : last.chunkCount,
            totalDocs: evt.type === 'rag_stored' ? evt.totalDocs : last.totalDocs,
            chunksAdded: evt.type === 'rag_ingest_complete' ? evt.added : last.chunksAdded,
          };
          return copy;
        });
        if (evt.type === 'rag_ingest_complete') {
          finalDocs = evt.allDocs;
          finalSources = evt.allSources;
        }
        if (evt.type === 'rag_ingest_error') throw new Error(evt.message);
      }
    );

    if (finalDocs) setRagDocs(finalDocs);
    if (finalSources) setRagSources(finalSources);
    notify(`Ingested "${resolvedSourceName}"`, 'success');
  };

  const clearRag = async () => {
    const res = await fetch('/api/rag/docs', { method: 'DELETE' });
    if (!res.ok) return notify('Failed to clear RAG store', 'error');
    setRagDocs([]);
    setRagSources([]);
    notify('Cleared all RAG documents', 'success');
  };

  const deleteRagSource = async (name) => {
    const res = await fetch(`/api/rag/docs/source/${encodeURIComponent(name)}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) return notify(data.error || 'Delete failed', 'error');
    setRagDocs(data.allDocs || []);
    setRagSources(data.allSources || []);
    notify(`Removed source "${name}"`, 'success');
  };

  const deleteRagChunk = async (id) => {
    const res = await fetch(`/api/rag/docs/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) return notify(data.error || 'Delete failed', 'error');
    setRagDocs(data.allDocs || []);
    setRagSources(data.allSources || []);
  };

  // --- Cache actions ---
  const clearCache = async () => {
    const res = await fetch('/api/cache', { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) return notify(data.error || 'Failed to flush cache', 'error');
    setCacheStats(data.stats);
    notify('Semantic cache flushed', 'success');
  };

  // --- Golden set actions ---
  const addGolden = async (payload) => {
    const res = await fetch('/api/golden', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setGoldenEntries((prev) => [data, ...prev]);
    notify('Saved golden entry', 'success');
  };

  const updateGolden = async (id, payload) => {
    const res = await fetch(`/api/golden/${id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setGoldenEntries((prev) => prev.map((e) => (e.id === id ? data : e)));
    notify(`Updated golden entry #${id}`, 'success');
  };

  const deleteGolden = async (id) => {
    const res = await fetch(`/api/golden/${id}`, { method: 'DELETE' });
    if (!res.ok) return notify('Failed to delete golden entry', 'error');
    setGoldenEntries((prev) => prev.filter((e) => e.id !== id));
  };

  const useGolden = async (entry) => {
    if (entry.sourceText) {
      const sName = entry.sourceName || `golden-${entry.id}`;
      if (!ragDocs.some((d) => d.metadata.sourceName === sName)) {
        await ingestRag({ text: entry.sourceText, sourceName: sName, strategy: 'recursive', chunkSize: 400, overlap: 60 }, () => {});
      }
    }
    setInput(entry.question);
    setReferenceAnswer(entry.referenceAnswer);
    setUseRag(true);
    setSidebarTab('config');
    setShowGoldenModal(false);
    notify(`Loaded golden entry #${entry.id}`, 'info');
  };

  const saveTurnToGolden = async (turn) => {
    try {
      await addGolden({ question: turn.userInput, referenceAnswer: turn.finalContent });
      setSavedGoldenTurnIds((prev) => new Set(prev).add(turn.id));
    } catch (e) {
      notify(`Failed to save: ${e.message}`, 'error');
    }
  };

  // --- Approvals & Session ---
  const decide = async (approvalId, approved) => {
    const res = await fetch(`/api/approve/${encodeURIComponent(approvalId)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approved }),
    });
    if (!res.ok) notify('Failed to submit approval decision', 'error');
  };

  const resetSession = async () => {
    stopTurn();
    const res = await fetch('/api/session/reset', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: 'default' }),
    });
    if (!res.ok) return notify('Failed to reset session', 'error');
    setTurns([]);
    setSelectedTurnId(null);
    notify('Started new session', 'info');
  };

  const stopTurn = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  };

  const resolveJudgeFields = () => {
    if (!runEval) return {};
    if (useCustomJudge && judgeProvider && judgeModel) {
      const cfg = judgeProvider === 'ollama' ? { baseUrl: ollamaBaseUrl } : { apiKey: apiKeys[judgeProvider] };
      return { judgeProvider, judgeModel, judgeConfig: cfg };
    }
    if (meta.defaultJudge?.provider && meta.defaultJudge?.model) {
      return {}; // Let server fall back to EVAL_JUDGE_PROVIDER / EVAL_JUDGE_MODEL
    }
    return { judgeProvider: chatProvider, judgeModel: chatModel, judgeConfig: chatConfig };
  };

  const executeTurn = async (promptText, overrides = {}) => {
    const trimmed = String(promptText || '').trim();
    if (!trimmed) return null;

    const effectiveUseRag = overrides.useRag ?? useRag;
    const effectiveUseCache = overrides.useSemanticCache ?? useSemanticCache;
    const effectiveUseReranker = overrides.useReranker ?? useReranker;
    const effectiveRef = overrides.referenceAnswer !== undefined ? overrides.referenceAnswer : referenceAnswer;

    const turnId = `turn-${++turnSeqRef.current}`;
    const configSnapshot = {
      chatProvider, chatModel, embedProvider, embedModel,
      useRag: effectiveUseRag, ragTopK, useReranker: effectiveUseReranker,
      useSemanticCache: effectiveUseCache, semanticCacheThreshold,
      enabledTools: [...enabledTools], temperature, maxTokens, systemPrompt,
    };

    const newTurn = {
      id: turnId,
      userInput: trimmed,
      rounds: {},
      roundOrder: [],
      evaluation: null,
      complete: false,
      error: null,
      finalContent: '',
      timeline: [],
      configSnapshot,
    };

    setTurns((prev) => [...prev, newTurn]);
    setSelectedTurnId(turnId);
    setVizCollapsed(false);
    setVizTab('turn');

    const updateTurn = (updater) => {
      setTurns((prev) => prev.map((t) => (t.id === turnId ? updater(t) : t)));
    };

    let finalEval = null;
    let finalErr = null;

    const onEvent = (evt) => {
      updateTurn((t) => {
        const next = { ...t, timeline: [...t.timeline, evt] };
        switch (evt.type) {
          case 'cache_hit':
            next.cacheResult = { hit: true, score: evt.score, matchedQuery: evt.matchedQuery, savedUsage: evt.savedUsage };
            break;
          case 'cache_miss':
            next.cacheResult = { hit: false };
            break;
          case 'cache_warning':
            next.cacheWarning = evt.message;
            break;
          case 'rag_retrieval':
            next.ragRetrieval = evt;
            break;
          case 'rerank_result':
            next.ragRetrieval = next.ragRetrieval ? { ...next.ragRetrieval, reranked: evt.reranked, durationMs: (next.ragRetrieval.durationMs || 0) } : next.ragRetrieval;
            break;
          case 'llm_prompt':
          case 'llm_response':
          case 'tool_call_pending':
          case 'tool_call_auto_approved':
          case 'tool_call_decided':
          case 'tool_executing':
          case 'tool_result':
            if (evt.round != null) {
              next.roundOrder = next.roundOrder.includes(evt.round) ? next.roundOrder : [...next.roundOrder, evt.round];
              next.rounds = { ...next.rounds, [evt.round]: [...(next.rounds[evt.round] || []), evt] };
            }
            break;
          case 'max_rounds_reached':
            next.maxRoundsReached = evt.maxRounds;
            break;
          case 'eval_result':
            next.evaluation = evt.evaluation;
            finalEval = evt.evaluation;
            break;
          case 'turn_complete':
            next.complete = true;
            next.finalContent = evt.finalContent;
            break;
          case 'turn_cancelled':
            next.error = 'Turn cancelled by user.';
            finalErr = next.error;
            break;
          case 'error':
          case 'fatal_error':
            next.error = evt.message;
            finalErr = evt.message;
            break;
          default:
            break;
        }
        return next;
      });
    };

    const ac = new AbortController();
    abortRef.current = ac;
    try {
      await streamNdjson(
        '/api/agent/turn',
        {
          sessionId: overrides.sessionId || 'default',
          userInput: trimmed,
          chatProvider, chatModel, chatConfig,
          systemPrompt: systemPrompt.trim() || undefined,
          temperature, maxTokens,
          autoApprove: overrides.autoApprove ?? autoApprove,
          maxRounds,
          useRag: effectiveUseRag,
          ragTopK,
          useReranker: effectiveUseReranker,
          embedProvider, embedModel, embedConfig,
          enabledTools,
          runEval,
          ...resolveJudgeFields(),
          referenceAnswer: effectiveUseRag && effectiveRef?.trim() ? effectiveRef.trim() : undefined,
          useSemanticCache: effectiveUseCache,
          semanticCacheThreshold,
          resetHistory: overrides.resetHistory,
        },
        onEvent,
        { signal: ac.signal }
      );
    } catch (e) {
      if (e?.name === 'AbortError') {
        updateTurn((t) => ({ ...t, error: t.error || 'Turn cancelled by user.' }));
        finalErr = 'Cancelled';
      } else {
        updateTurn((t) => ({ ...t, error: e.message }));
        finalErr = e.message;
      }
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
    }

    if (effectiveUseCache) refreshCacheStats();
    return { evaluation: finalEval, error: finalErr };
  };

  const send = async () => {
    if (!input.trim() || busy) return;
    const text = input;
    setInput('');
    setBusy(true);
    await executeTurn(text);
    setBusy(false);
  };

  const runGoldenBenchmark = async (entries, onRow) => {
    setBusy(true);
    const ingestedNames = new Set(ragDocs.map((d) => d.metadata.sourceName));
    try {
      for (const entry of entries) {
        if (entry.sourceText && entry.sourceName && !ingestedNames.has(entry.sourceName)) {
          await ingestRag({ text: entry.sourceText, sourceName: entry.sourceName, strategy: 'recursive', chunkSize: 400, overlap: 60 }, () => {});
          ingestedNames.add(entry.sourceName);
        }
        const res = await executeTurn(entry.question, {
          sessionId: `bench-${entry.id}`,
          resetHistory: true,
          useRag: true,
          autoApprove: true,
          referenceAnswer: entry.referenceAnswer,
        });
        onRow({
          id: entry.id,
          question: entry.question,
          error: res?.error || null,
          latencyMs: res?.evaluation?.heuristics?.latencyMs ?? null,
          helpfulness: res?.evaluation?.judge?.helpfulness ?? null,
          overallRagas: U.computeOverallRagas(res?.evaluation?.ragas),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleNodeClick = (key) => {
    if (key === 'retrieval' || key === 'rerank') setSidebarTab('rag');
    else if (key === 'tools') setSidebarTab('tools');
    else if (key === 'cache') setSidebarTab('config');
    else if (key === 'eval' || key === 'results') { setVizCollapsed(false); setVizTab('compare'); }
    else { setVizCollapsed(false); setVizTab('turn'); }
  };

  const cmdkActions = useMemo(() => [
    { id: 'new-session', label: 'New Session (Reset Chat)', icon: 'rotateCcw', run: resetSession },
    { id: 'golden', label: 'Open Golden Set Modal', icon: 'clipboardList', run: () => setShowGoldenModal(true) },
    { id: 'tab-tools', label: 'Sidebar: Tools Panel', icon: 'wrench', run: () => setSidebarTab('tools') },
    { id: 'tab-rag', label: 'Sidebar: RAG Ingestion', icon: 'layers', run: () => setSidebarTab('rag') },
    { id: 'tab-config', label: 'Sidebar: Configuration', icon: 'gear', run: () => setSidebarTab('config') },
    { id: 'toggle-rag', label: `${useRag ? 'Disable' : 'Enable'} Hybrid RAG`, icon: 'search', run: () => setUseRag((v) => !v) },
    { id: 'toggle-cache', label: `${useSemanticCache ? 'Disable' : 'Enable'} Semantic Cache`, icon: 'zap', run: () => setUseSemanticCache((v) => !v) },
    { id: 'toggle-eval', label: `${runEval ? 'Disable' : 'Enable'} Evaluation`, icon: 'barChart', run: () => setRunEval((v) => !v) },
    { id: 'viz-turn', label: 'Drawer: Agent Turn Sequence', icon: 'gitBranch', run: () => { setVizCollapsed(false); setVizTab('turn'); } },
    { id: 'viz-ingest', label: 'Drawer: Ingestion Pipeline', icon: 'package', run: () => { setVizCollapsed(false); setVizTab('ingest'); } },
    { id: 'viz-compare', label: 'Drawer: Experiment Compare', icon: 'gitCompare', run: () => { setVizCollapsed(false); setVizTab('compare'); } },
    { id: 'viz-trace', label: 'Drawer: Event Trace Log', icon: 'terminal', run: () => { setVizCollapsed(false); setVizTab('trace'); } },
    { id: 'health', label: 'Refresh System Health', icon: 'activity', run: () => { refreshHealth(); setShowHealth(true); } },
  ], [useRag, useSemanticCache, runEval, refreshHealth]);

  const healthDotTone = health?.storage?.connected && health?.cache?.connected ? 'green' : 'orange';

  return (
    <div className="app">
      {/* Two-tier developer-tool header */}
      <header className="header-shell">
        <div className="header-top">
          <div className="header-left">
            <img src="/logo.png" alt="AgentVizLab" className="logo-dot" />
            <div style={{ minWidth: 0 }}>
              <div className="header-brand-row">
                <h1>AgentVizLab</h1>
                <span className="version-pill">LAB</span>
              </div>
              <div className="header-sub">Multi-provider agent loop, tool approval, hybrid RAG, semantic cache &amp; evaluation</div>
            </div>
          </div>

          <div className="header-actions">
            <button type="button" className="small-btn" onClick={() => setShowCmdk(true)} title="Command Palette (Cmd+K)">
              <Icon name="command" size={12} /> Search <span className="kbd">Cmd+K</span>
            </button>
            <button type="button" className="small-btn" onClick={() => setShowGoldenModal(true)}>
              <Icon name="clipboardList" size={12} /> Golden ({goldenEntries.length})
            </button>
            <button type="button" className="small-btn" onClick={resetSession}>
              <Icon name="rotateCcw" size={12} /> New Chat
            </button>
            <button type="button" className="small-btn" onClick={() => { refreshHealth(); setShowHealth((v) => !v); }}>
              <span className={`status-dot ${healthDotTone}`} /> Status
            </button>

            {showHealth && (
              <div className="health-popover" role="dialog" aria-label="System Health">
                <div className="sidebar-section-head" style={{ marginBottom: 4 }}>
                  <h2 style={{ margin: 0 }}>System Health</h2>
                  <button type="button" className="link-btn" onClick={() => setShowHealth(false)}>Close</button>
                </div>
                <div className="health-row">
                  <span className="health-key"><Icon name="database" size={12} /> RAG Store</span>
                  <span className="health-val">{health?.storage?.mode || '...'} {health?.storage?.connected ? '(PG)' : '(fallback)'}</span>
                </div>
                <div className="health-row">
                  <span className="health-key"><Icon name="clipboardList" size={12} /> Golden Set</span>
                  <span className="health-val">{health?.golden?.mode || '...'}</span>
                </div>
                <div className="health-row">
                  <span className="health-key"><Icon name="zap" size={12} /> Sem. Cache</span>
                  <span className="health-val">{health?.cache?.mode || '...'}</span>
                </div>
                <div className="health-row">
                  <span className="health-key"><Icon name="barChart" size={12} /> RAGAS Python</span>
                  <span className={`health-val ${health?.ragas?.available ? 'text-green' : 'text-orange'}`}>
                    {health?.ragas?.available ? 'ready' : 'unavailable'}
                  </span>
                </div>
                <div className="health-row">
                  <span className="health-key"><Icon name="bot" size={12} /> Env Keys</span>
                  <span className="health-val">
                    {Object.entries(health?.providers || {}).filter(([, ok]) => ok).map(([k]) => k).join(', ') || 'none'}
                  </span>
                </div>
                <div className="btn-row" style={{ marginTop: 8 }}>
                  <button type="button" className="small-btn" onClick={refreshHealth}><Icon name="refresh" size={11} /> Refresh</button>
                  <button type="button" className="small-btn danger" onClick={clearCache}><Icon name="trash" size={11} /> Flush Cache</button>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="header-controls">
          <div className="control-group">
            <select value={chatProvider} onChange={(e) => setChatProvider(e.target.value)} aria-label="Chat provider">
              {meta.providers.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
            <input type="text" placeholder="model" value={chatModel} onChange={(e) => setChatModel(e.target.value)} className="mono" style={{ width: 168 }} aria-label="Chat model" />
            {chatProvider === 'ollama' ? (
              <input type="text" placeholder="Ollama base URL" value={ollamaBaseUrl} onChange={(e) => setOllamaBaseUrl(e.target.value)} className="mono" style={{ width: 180 }} aria-label="Ollama base URL" />
            ) : (
              <div className="secret-input-wrap">
                <input
                  type={showSecret ? 'text' : 'password'}
                  placeholder={meta.configuredProviders?.[chatProvider] ? `${chatProvider} key (env set)` : `${chatProvider} API key`}
                  value={apiKeys[chatProvider] || ''}
                  onChange={(e) => setApiKeys((prev) => ({ ...prev, [chatProvider]: e.target.value }))}
                  style={{ width: 180 }}
                  aria-label={`${chatProvider} API key`}
                />
                <button type="button" className="secret-eye-btn" onClick={() => setShowSecret((v) => !v)} aria-label={showSecret ? 'Hide API key' : 'Show API key'}>
                  <Icon name={showSecret ? 'eyeOff' : 'eye'} size={13} />
                </button>
              </div>
            )}
          </div>

          <div className="control-group">
            <button type="button" className={`toggle-chip ${autoApprove ? 'active amber' : ''}`} onClick={() => setAutoApprove((v) => !v)}>
              <Icon name="gear" size={12} /> Auto-approve
            </button>
            <label className="inline" title="Max LLM-tool rounds">
              loop
              <input
                type="number" min="1" max="25" value={maxRounds}
                className="mono" style={{ width: 44 }}
                onChange={(e) => setMaxRounds(U.clampNumber(e.target.value, 1, 25, 6))}
              />
            </label>
            <span className="control-divider" />
            <button type="button" className={`toggle-chip ${useRag ? 'active cyan' : ''}`} onClick={() => setUseRag((v) => !v)}>
              <Icon name="search" size={12} /> RAG
            </button>
            {useRag && (
              <>
                <label className="inline">
                  top-K
                  <input type="number" min="1" max="20" value={ragTopK} className="mono" style={{ width: 44 }} onChange={(e) => setRagTopK(U.clampNumber(e.target.value, 1, 20, 3))} />
                </label>
                <button type="button" className={`toggle-chip ${useReranker ? 'active cyan' : ''}`} onClick={() => setUseReranker((v) => !v)}>
                  <Icon name="target" size={12} /> Rerank
                </button>
              </>
            )}
            <span className="control-divider" />
            <button type="button" className={`toggle-chip ${useSemanticCache ? 'active amber' : ''}`} onClick={() => setUseSemanticCache((v) => !v)}>
              <Icon name="zap" size={12} /> Cache
            </button>
            {useSemanticCache && (
              <label className="inline">
                thr
                <input
                  type="number" min="0.5" max="1" step="0.01" value={semanticCacheThreshold}
                  className="mono" style={{ width: 54 }}
                  onChange={(e) => setSemanticCacheThreshold(U.clampNumber(e.target.value, 0.5, 1, 0.93))}
                />
              </label>
            )}
            <button type="button" className={`toggle-chip ${runEval ? 'active green' : ''}`} onClick={() => setRunEval((v) => !v)}>
              <Icon name="barChart" size={12} /> Eval
            </button>
          </div>
        </div>
      </header>

      {/* Main 3-column workbench */}
      <div className="body">
        <aside className="sidebar">
          <div className="sidebar-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={sidebarTab === 'tools'} className={`sidebar-tab ${sidebarTab === 'tools' ? 'active' : ''}`} onClick={() => setSidebarTab('tools')}>
              <Icon name="wrench" size={12} /> Tools
            </button>
            <button type="button" role="tab" aria-selected={sidebarTab === 'rag'} className={`sidebar-tab ${sidebarTab === 'rag' ? 'active' : ''}`} onClick={() => setSidebarTab('rag')}>
              <Icon name="layers" size={12} /> RAG
            </button>
            <button type="button" role="tab" aria-selected={sidebarTab === 'config'} className={`sidebar-tab ${sidebarTab === 'config' ? 'active' : ''}`} onClick={() => setSidebarTab('config')}>
              <Icon name="gear" size={12} /> Config
            </button>
          </div>
          <div className="sidebar-scroll">
            {sidebarTab === 'tools' && (
              <ToolsPanel
                tools={tools} enabled={enabledTools} onToggle={toggleTool}
                onSetAll={setEnabledTools} onSave={saveTool} onRemove={removeTool} notify={notify}
              />
            )}
            {sidebarTab === 'rag' && (
              <RagPanel
                docs={ragDocs} sources={ragSources} providersList={meta.providers}
                embedProvider={embedProvider} setEmbedProvider={setEmbedProvider}
                embedModel={embedModel} setEmbedModel={setEmbedModel}
                onIngest={ingestRag} onClear={clearRag}
                onDeleteSource={deleteRagSource} onDeleteChunk={deleteRagChunk}
              />
            )}
            {sidebarTab === 'config' && (
              <ConfigPanel
                providersList={meta.providers}
                systemPrompt={systemPrompt} setSystemPrompt={setSystemPrompt}
                temperature={temperature} setTemperature={setTemperature}
                maxTokens={maxTokens} setMaxTokens={setMaxTokens}
                useCustomJudge={useCustomJudge} setUseCustomJudge={setUseCustomJudge}
                judgeProvider={judgeProvider} setJudgeProvider={setJudgeProvider}
                judgeModel={judgeModel} setJudgeModel={setJudgeModel}
                defaultJudge={meta.defaultJudge}
                referenceAnswer={referenceAnswer} setReferenceAnswer={setReferenceAnswer}
                cacheStats={cacheStats} onRefreshCache={refreshCacheStats} onClearCache={clearCache}
                ollamaBaseUrl={ollamaBaseUrl}
                onSelectOllamaModel={(kind, name) => {
                  if (kind === 'chat') { setChatProvider('ollama'); setChatModel(name); }
                  else { setEmbedProvider('ollama'); setEmbedModel(name); }
                  notify(`Selected ${name} for ${kind}`, 'info');
                }}
                notify={notify}
              />
            )}
          </div>
        </aside>

        <main className="main">
          <div className="log-panel">
            <div className="log-scroll" ref={logRef}>
              {turns.length === 0 && (
                <div className="empty-state">
                  <div className="empty-icon"><Icon name="activity" size={22} /></div>
                  <h3>Ready to run an experiment</h3>
                  <div className="desc">
                    Send a prompt below to trace tool calls, hybrid RAG retrieval, semantic cache hits, and live evaluations.
                  </div>
                  <div className="starter-grid">
                    {QUICK_PROMPTS.map((q) => (
                      <button
                        key={q.title}
                        type="button"
                        className="starter-btn"
                        onClick={() => {
                          if (q.enableRag !== undefined) setUseRag(q.enableRag);
                          if (q.enableCache !== undefined) setUseSemanticCache(q.enableCache);
                          setInput(q.prompt);
                          composerRef.current?.focus();
                        }}
                      >
                        <Icon name={q.enableRag ? 'search' : q.enableCache ? 'zap' : 'wrench'} size={15} style={{ marginTop: 2, color: 'var(--violet)' }} />
                        <div>
                          <div className="starter-btn-title">{q.title}</div>
                          <div className="starter-btn-sub">{q.sub}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {turns.map((t, i) => {
                const isSelected = activeTurn?.id === t.id;
                return (
                  <section key={t.id} className={`turn-group ${isSelected ? 'selected' : ''}`}>
                    <div className="turn-group-head" onClick={() => setSelectedTurnId(t.id)} title="Click to inspect this turn in the side graph and drawer">
                      <span className="turn-group-title">
                        <Icon name="activity" size={12} /> Turn #{i + 1}
                        <Badge tone="off">{t.configSnapshot?.chatProvider}/{t.configSnapshot?.chatModel}</Badge>
                        {t.cacheResult?.hit && <Badge tone="green">cache hit</Badge>}
                      </span>
                      <span className="turn-group-meta">
                        {t.evaluation?.heuristics?.latencyMs != null && <span>{U.formatLatency(t.evaluation.heuristics.latencyMs)}</span>}
                        {isSelected && <Badge tone="violet">inspecting</Badge>}
                      </span>
                    </div>

                    <div className="msg-block user">
                      <div className="lbl"><Icon name="user" size={11} /> User Input</div>
                      <div style={{ whiteSpace: 'pre-wrap' }}>{t.userInput}</div>
                    </div>

                    {t.ragRetrieval && <HybridRetrievalPanel retrieval={t.ragRetrieval} />}

                    {t.cacheResult && (
                      <div className={`msg-block ${t.cacheResult.hit ? 'assistant' : 'warn'}`}>
                        <div className="lbl"><Icon name="zap" size={11} /> Semantic Cache</div>
                        {t.cacheResult.hit ? (
                          <div>
                            <b className="text-green">HIT</b> <span className="mono">(sim={t.cacheResult.score?.toFixed(3)})</span> — LLM call skipped
                            {t.cacheResult.matchedQuery && <div className="desc-xs" style={{ marginTop: 2 }}>matched: "{t.cacheResult.matchedQuery}"</div>}
                          </div>
                        ) : (
                          <span>MISS — proceeding to LLM</span>
                        )}
                      </div>
                    )}

                    {t.cacheWarning && <div className="msg-block warn"><div className="lbl"><Icon name="alertTriangle" size={11} /> Cache Warning</div>{t.cacheWarning}</div>}

                    {t.roundOrder.map((r) => (
                      <RoundCard key={r} round={r} events={t.rounds[r]} turnComplete={t.complete} turnError={t.error} onDecide={decide} />
                    ))}

                    {t.maxRoundsReached && (
                      <div className="msg-block warn">
                        <div className="lbl"><Icon name="alertTriangle" size={11} /> Max Rounds Reached</div>
                        Stopped after {t.maxRoundsReached} rounds while tool calls were still pending.
                      </div>
                    )}

                    {t.complete && !t.error && t.finalContent && (
                      <div className="btn-row" style={{ marginTop: 6 }}>
                        <button type="button" className="small-btn" disabled={savedGoldenTurnIds.has(t.id)} onClick={() => saveTurnToGolden(t)}>
                          <Icon name={savedGoldenTurnIds.has(t.id) ? 'checkCircle' : 'star'} size={12} />
                          {savedGoldenTurnIds.has(t.id) ? 'Saved to Golden Set' : 'Save to Golden Set'}
                        </button>
                      </div>
                    )}

                    {t.evaluation && <EvalBlock evaluation={t.evaluation} configSnapshot={t.configSnapshot} />}
                    {t.error && <div className="msg-block error" style={{ marginTop: 8 }}><div className="lbl"><Icon name="alertTriangle" size={11} /> Error</div>{t.error}</div>}
                  </section>
                );
              })}
            </div>

            <div className="chat-input-bar">
              <textarea
                ref={composerRef}
                rows={1}
                placeholder="Ask the agent something... (Enter to send, Shift+Enter for newline)"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
                disabled={busy}
              />
              {busy ? (
                <button type="button" className="stop-btn" onClick={stopTurn}>
                  <Icon name="square" size={12} /> Stop
                </button>
              ) : (
                <button type="button" className="send-btn" disabled={!input.trim()} onClick={send}>
                  <Icon name="send" size={13} /> Send
                </button>
              )}
            </div>
          </div>

          <aside className="right-col">
            <RadialFlowGraph
              flow={flow} currentRound={activeRound}
              useRag={activeTurn ? Boolean(activeTurn.configSnapshot?.useRag) : useRag}
              useCache={activeTurn ? Boolean(activeTurn.configSnapshot?.useSemanticCache) : useSemanticCache}
              useReranker={activeTurn ? Boolean(activeTurn.configSnapshot?.useReranker) : useReranker}
              onNodeClick={handleNodeClick}
            />
            <EvalMetrics turn={activeTurn} />
          </aside>
        </main>
      </div>

      {/* Bottom resizable drawer */}
      <div className={`viz-full-width ${vizCollapsed ? 'collapsed' : ''}`} style={vizCollapsed ? undefined : { height: vizHeight }}>
        <div className="viz-resize-handle" onMouseDown={startVizResize} />
        <div className="viz-header-bar">
          <span className="viz-header-title"><Icon name="activity" size={12} /> Process Visualizations</span>
          <button type="button" className="link-btn" onClick={() => setVizCollapsed((c) => !c)}>
            <Icon name={vizCollapsed ? 'chevronRight' : 'chevronDown'} size={13} />
            {vizCollapsed ? 'Expand' : 'Collapse'}
          </button>
        </div>
        {!vizCollapsed && (
          <div className="viz-content">
            <div className="viz-tabs">
              <button type="button" className={`viz-tab ${vizTab === 'turn' ? 'active' : ''}`} onClick={() => setVizTab('turn')}>
                <Icon name="gitBranch" size={12} /> Sequence Diagram
              </button>
              <button type="button" className={`viz-tab ${vizTab === 'ingest' ? 'active' : ''}`} onClick={() => setVizTab('ingest')}>
                <Icon name="package" size={12} /> Ingestion Pipeline
              </button>
              <button type="button" className={`viz-tab ${vizTab === 'compare' ? 'active' : ''}`} onClick={() => setVizTab('compare')}>
                <Icon name="gitCompare" size={12} /> Compare ({turns.length})
              </button>
              <button type="button" className={`viz-tab ${vizTab === 'trace' ? 'active' : ''}`} onClick={() => setVizTab('trace')}>
                <Icon name="terminal" size={12} /> Event Trace
              </button>
            </div>

            {vizTab === 'turn' && (
              <TurnSequenceDiagram
                turn={activeTurn}
                nav={
                  <HistoryNav
                    index={activeTurnIndex}
                    total={turns.length}
                    onPrev={() => setSelectedTurnId(turns[Math.max(0, activeTurnIndex - 1)]?.id)}
                    onNext={() => setSelectedTurnId(turns[Math.min(turns.length - 1, activeTurnIndex + 1)]?.id)}
                  />
                }
              />
            )}
            {vizTab === 'ingest' && (
              <IngestVisualizer
                ingest={ingestHistory.length ? ingestHistory[ingestVizIndex ?? ingestHistory.length - 1] : null}
                nav={
                  <HistoryNav
                    index={ingestVizIndex ?? ingestHistory.length - 1}
                    total={ingestHistory.length}
                    onPrev={() => setIngestVizIndex(Math.max(0, (ingestVizIndex ?? ingestHistory.length - 1) - 1))}
                    onNext={() => {
                      const n = Math.min(ingestHistory.length - 1, (ingestVizIndex ?? ingestHistory.length - 1) + 1);
                      setIngestVizIndex(n === ingestHistory.length - 1 ? null : n);
                    }}
                  />
                }
              />
            )}
            {vizTab === 'compare' && <CompareTab turns={turns} />}
            {vizTab === 'trace' && <EventTraceTab turn={activeTurn} />}
          </div>
        )}
      </div>

      {showGoldenModal && (
        <GoldenSetModal
          entries={goldenEntries}
          onAdd={addGolden}
          onUpdate={updateGolden}
          onDelete={deleteGolden}
          onUse={useGolden}
          onRunAll={runGoldenBenchmark}
          onClose={() => setShowGoldenModal(false)}
        />
      )}

      {showCmdk && <CommandPalette actions={cmdkActions} onClose={() => setShowCmdk(false)} />}

      <div className="toast-stack" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}>
            <span>{t.message}</span>
            <button type="button" className="small-btn ghost" style={{ padding: 2 }} onClick={() => setToasts((p) => p.filter((x) => x.id !== t.id))}>
              <Icon name="x" size={12} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
