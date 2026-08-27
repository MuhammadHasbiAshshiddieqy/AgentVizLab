const { useState, useEffect, useRef, useMemo } = React;

const FLOW_STEPS = [
  { key: 'input', label: 'User Input', icon: 'message' },
  { key: 'cache', label: 'Semantic Cache', icon: 'zap', cacheOnly: true },
  { key: 'retrieval', label: 'RAG Retrieval', icon: 'search', ragOnly: true },
  { key: 'rerank', label: 'Reranker', icon: 'target', rerankOnly: true },
  { key: 'prompt', label: 'LLM Prompt', icon: 'bot' },
  { key: 'response', label: 'LLM Response', icon: 'messageCircle' },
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

function newFlowState(useRag, useCache, useReranker) {
  const s = {};
  for (const step of FLOW_STEPS) {
    if (step.ragOnly && !useRag) s[step.key] = 'skipped';
    else if (step.cacheOnly && !useCache) s[step.key] = 'skipped';
    else if (step.rerankOnly && !(useRag && useReranker)) s[step.key] = 'skipped';
    else s[step.key] = 'idle';
  }
  return s;
}

function newIngestState() {
  const s = {};
  for (const step of INGEST_STEPS) s[step.key] = 'idle';
  return s;
}

async function streamNdjson(url, payload, onEvent) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.body) throw new Error('Streaming not supported by this browser/response.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      try { onEvent(JSON.parse(line)); } catch (e) { /* ignore partial line */ }
    }
  }
}

// ---------------------------------------------------------------- Icons ----
// Small inline Lucide-style line icons -- AgentVizLab's styling guide calls
// for no emoji as UI icons, so these replace every emoji glyph used below.
// Hand-inlined (not vendored from a CDN) to keep the app dependency-free.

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
};

function Icon({ name, size = 14, style }) {
  const path = ICON_PATHS[name];
  if (!path) return null;
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
      style={{ display: 'inline-block', verticalAlign: '-2px', flexShrink: 0, ...style }}
    >
      {path}
    </svg>
  );
}

function Badge({ on, children, tone }) {
  return <span className={`badge ${on ? 'on' : 'off'} ${tone || ''}`}>{children}</span>;
}

// ------------------------------------------------------------- Markdown ----
// Minimal hand-rolled renderer (bold/italic/inline code/lists) for LLM
// response text -- no new vendored dependency, matches this app's existing
// "no build step, keep it small" approach.

function renderInline(text) {
  const parts = [];
  const regex = /\*\*(.+?)\*\*|`(.+?)`|\*(.+?)\*|_(.+?)_/g;
  let lastIndex = 0;
  let match;
  let key = 0;
  while ((match = regex.exec(text))) {
    if (match.index > lastIndex) parts.push(text.slice(lastIndex, match.index));
    if (match[1] !== undefined) parts.push(<strong key={key++}>{match[1]}</strong>);
    else if (match[2] !== undefined) parts.push(<code key={key++}>{match[2]}</code>);
    else if (match[3] !== undefined) parts.push(<em key={key++}>{match[3]}</em>);
    else if (match[4] !== undefined) parts.push(<em key={key++}>{match[4]}</em>);
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts;
}

function Markdown({ text }) {
  if (!text) return null;
  const lines = text.split('\n');
  const blocks = [];
  let listItems = null;
  let listType = null; // 'ul' | 'ol'

  const flushList = () => {
    if (listItems) {
      blocks.push(listType === 'ol' ? <ol key={blocks.length}>{listItems}</ol> : <ul key={blocks.length}>{listItems}</ul>);
      listItems = null;
      listType = null;
    }
  };

  lines.forEach((line, i) => {
    const trimmed = line.trim();
    const bulletMatch = trimmed.match(/^[-*]\s+(.*)/);
    const numMatch = trimmed.match(/^\d+\.\s+(.*)/);
    if (bulletMatch) {
      if (listType !== 'ul') { flushList(); listType = 'ul'; listItems = []; }
      listItems.push(<li key={i}>{renderInline(bulletMatch[1])}</li>);
    } else if (numMatch) {
      if (listType !== 'ol') { flushList(); listType = 'ol'; listItems = []; }
      listItems.push(<li key={i}>{renderInline(numMatch[1])}</li>);
    } else if (trimmed === '') {
      flushList();
    } else {
      flushList();
      blocks.push(<p key={blocks.length}>{renderInline(line)}</p>);
    }
  });
  flushList();
  return <>{blocks}</>;
}

// ---------------------------------------------------------------- Tools ----

const DEFAULT_TOOL_CODE = `// Full function bodies work -- multiple statements, conditionals, loops,
// try/catch, real fetch calls. Not limited to a single return line.
if (!args.city) {
  throw new Error('city is required');
}
const res = await fetch(\`https://example.com/api?city=\${encodeURIComponent(args.city)}\`);
if (!res.ok) throw new Error(\`upstream error \${res.status}\`);
return await res.json();`;

const PARAM_TYPES = ['string', 'number', 'boolean', 'array', 'object'];

function ToolsPanel({ tools, enabled, onToggle, onAdd, onRemove }) {
  const [showModal, setShowModal] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [params, setParams] = useState([]);
  const [code, setCode] = useState(DEFAULT_TOOL_CODE);
  const [err, setErr] = useState('');

  const addParam = () => setParams((p) => [...p, { name: '', type: 'string', required: true, description: '' }]);
  const updateParam = (i, patch) => setParams((p) => p.map((row, idx) => (idx === i ? { ...row, ...patch } : row)));
  const removeParam = (i) => setParams((p) => p.filter((_, idx) => idx !== i));

  const resetForm = () => {
    setName(''); setDescription(''); setParams([]); setCode(DEFAULT_TOOL_CODE); setErr('');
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
    try {
      await onAdd({ name, description, parameters, code });
      setShowModal(false);
      resetForm();
    } catch (e) { setErr(e.message); }
  };

  return (
    <div>
      <h2>Tools Panel</h2>
      <div className="desc" style={{ marginBottom: 8 }}>Configure your agent's tools — uncheck any you don't want available this turn.</div>
      {tools.map((t) => (
        <div className="panel-card" key={t.name}>
          <label className="tool-row">
            <input type="checkbox" checked={enabled.includes(t.name)} onChange={() => onToggle(t.name)} />
            <div className="tool-row-body">
              <div className="title">
                {t.name}
                {t.isDefault ? <Badge on>default</Badge> : <Badge>custom</Badge>}
                {t.mocked && <Badge tone="purple">mocked</Badge>}
              </div>
              <div className="desc">{t.description}</div>
            </div>
          </label>
          {!t.isDefault && (
            <div className="btn-row">
              <button className="small-btn danger" onClick={() => onRemove(t.name)}>Remove</button>
            </div>
          )}
        </div>
      ))}
      <button className="add-tool-btn" onClick={() => setShowModal(true)}>+ Add Custom Tool</button>

      {showModal && (
        <div className="modal-backdrop" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 620 }}>
            <h3>Add Custom Tool</h3>
            <div className="field">
              <label>Name (identifier)</label>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="lookupOrder" />
            </div>
            <div className="field">
              <label>Description (shown to the LLM)</label>
              <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Look up an order by ID" />
            </div>

            <div className="field">
              <label>Parameters</label>
              {params.length === 0 && <div className="desc" style={{ marginBottom: 6 }}>No parameters yet — the tool will take no arguments.</div>}
              {params.map((p, i) => (
                <div className="param-row" key={i}>
                  <div className="param-row-top">
                    <input placeholder="name" value={p.name} onChange={(e) => updateParam(i, { name: e.target.value })} style={{ flex: 1, minWidth: 0 }} />
                    <button type="button" className="small-btn danger" onClick={() => removeParam(i)}><Icon name="x" /></button>
                  </div>
                  <div className="param-row-meta">
                    <select value={p.type} onChange={(e) => updateParam(i, { type: e.target.value })}>
                      {PARAM_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                    <label className="inline param-required">
                      <input type="checkbox" checked={p.required} onChange={(e) => updateParam(i, { required: e.target.checked })} />
                      required
                    </label>
                  </div>
                  <input
                    placeholder="description (optional, shown to the LLM)"
                    value={p.description}
                    onChange={(e) => updateParam(i, { description: e.target.value })}
                    style={{ width: '100%', marginTop: 4 }}
                  />
                </div>
              ))}
              <button type="button" className="small-btn" onClick={addParam} style={{ marginTop: 4 }}>+ Add parameter</button>
            </div>

            <div className="field">
              <label>Implementation — write it however's natural: a bare statement list, or a full <code>function(args) {'{'}...{'}'}</code> / <code>(args) =&gt; {'{'}...{'}'}</code>. May be async, use <code>await fetch(...)</code>, throw errors, etc.</label>
              <textarea className="wide code-editor" rows={9} value={code} onChange={(e) => setCode(e.target.value)} spellCheck={false} />
            </div>
            {err && <div style={{ color: 'var(--red)', fontSize: 12, marginBottom: 8 }}>{err}</div>}
            <div className="btn-row">
              <button className="small-btn" onClick={() => { setShowModal(false); }}>Cancel</button>
              <button className="btn approve" disabled={!name.trim()} onClick={submit}>Add Tool</button>
            </div>
          </div>
        </div>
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
          <div className={`ingest-step ${state[s.key]}`}>
            <div className="ingest-icon"><Icon name={s.icon} size={18} /></div>
            <div className="ingest-label">{s.label}</div>
            {meta[s.key] && <div className="ingest-meta">{meta[s.key]}</div>}
          </div>
          {i < INGEST_STEPS.length - 1 && <div className="ingest-arrow">→</div>}
        </React.Fragment>
      ))}
    </div>
  );
}

// Canned sample documents -- one click loads them into the ingest form so
// there's always something to test hybrid search / chunking / reranking
// against without having to go find or type real text first.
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

function RagPanel({ docs, config, onIngest, onClear }) {
  const [text, setText] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [strategy, setStrategy] = useState('fixed');
  const [chunkSize, setChunkSize] = useState(500);
  const [overlap, setOverlap] = useState(80);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ingestState, setIngestState] = useState(null);
  const [ingestMeta, setIngestMeta] = useState({});

  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true); setErr('');
    setIngestState(newIngestState());
    setIngestMeta({});
    try {
      await onIngest({ text, sourceName: sourceName || 'pasted-text', strategy, chunkSize, overlap }, (evt) => {
        switch (evt.type) {
          case 'rag_ingest_start':
            setIngestState((s) => ({ ...s, raw: 'done', chunk: 'active' }));
            setIngestMeta((m) => ({ ...m, raw: `${evt.charCount} chars` }));
            break;
          case 'rag_chunked':
            setIngestState((s) => ({ ...s, chunk: 'done', embed: 'active' }));
            setIngestMeta((m) => ({ ...m, chunk: `${evt.chunkCount} chunks (${evt.strategy})` }));
            break;
          case 'rag_embedded':
            setIngestState((s) => ({ ...s, embed: 'done', store: 'active' }));
            setIngestMeta((m) => ({ ...m, embed: `${evt.provider}/${evt.model}` }));
            break;
          case 'rag_stored':
            setIngestState((s) => ({ ...s, store: 'done' }));
            setIngestMeta((m) => ({ ...m, store: `${evt.totalDocs} total docs` }));
            break;
          case 'rag_ingest_error':
            setErr(evt.message);
            break;
        }
      });
      setText(''); setSourceName('');
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  return (
    <div>
      <h2>RAG / Data Ingestion</h2>
      <div className="desc" style={{ marginBottom: 8 }}>
        Each ingest adds to the existing store — nothing is replaced. Retrieval always
        searches across everything you've ingested so far.
      </div>
      <div className="panel-card">
        <div className="desc" style={{ marginBottom: 10 }}>
          Embeddings via <b>{config.embedProvider || '(not set)'}</b>{config.embedModel ? ` / ${config.embedModel}` : ''}
        </div>
        <select
          value=""
          onChange={(e) => {
            const sample = SAMPLE_DOCS.find((s) => s.key === e.target.value);
            if (sample) { setText(sample.text); setSourceName(sample.sourceName); }
          }}
          style={{ width: '100%', marginBottom: 10 }}
        >
          <option value="">— load a sample doc (nothing to paste? try one) —</option>
          {SAMPLE_DOCS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </select>
        <input placeholder="Source name (optional)" style={{ width: '100%', marginBottom: 10 }} value={sourceName} onChange={(e) => setSourceName(e.target.value)} />
        <textarea className="wide" rows={4} placeholder="Paste text to ingest..." value={text} onChange={(e) => setText(e.target.value)} style={{ marginBottom: 10 }} />
        <select value={strategy} onChange={(e) => setStrategy(e.target.value)} title="Chunking strategy" style={{ width: '100%', marginBottom: 10 }}>
          <option value="fixed">Fixed-size (char window)</option>
          <option value="recursive">Recursive (paragraph/sentence-aware)</option>
        </select>
        <div className="chunk-config-row">
          <label className="inline">size <input type="number" min="50" max="4000" value={chunkSize} onChange={(e) => setChunkSize(Math.max(50, parseInt(e.target.value, 10) || 50))} /></label>
          <label className="inline">overlap <input type="number" min="0" max="1000" value={overlap} onChange={(e) => setOverlap(Math.max(0, parseInt(e.target.value, 10) || 0))} /></label>
        </div>
        <div className="desc" style={{ marginBottom: 10 }}>
          {strategy === 'fixed'
            ? 'Slides a fixed-size window over raw characters — simple, but can cut sentences mid-word at chunk edges.'
            : 'Splits on paragraph → line → sentence boundaries first, only hard-cutting text with none of those — avoids mid-sentence cuts.'}
        </div>
        {err && <div style={{ color: 'var(--red)', fontSize: 11, marginTop: 4 }}>{err}</div>}
        <div className="btn-row">
          <button className="small-btn" disabled={busy || !text.trim()} onClick={submit}>{busy ? 'Ingesting…' : 'Ingest'}</button>
          {docs.length > 0 && <button className="small-btn danger" onClick={onClear}>Clear all ({docs.length})</button>}
        </div>
        {ingestState && <IngestPipeline state={ingestState} meta={ingestMeta} />}
        <div className="desc" style={{ marginTop: 6 }}>See the full pipeline breakdown below the chat ↓</div>
      </div>
      {docs.slice(-6).reverse().map((d) => (
        <div className="rag-doc" key={d.id}>
          <b>#{d.id}</b> · {d.metadata.sourceName} (chunk {d.metadata.chunkIndex})<br />
          {d.text.slice(0, 110)}{d.text.length > 110 ? '…' : ''}
        </div>
      ))}
      {docs.length === 0 && <div className="desc">No documents ingested yet.</div>}
    </div>
  );
}

function HybridRetrievalPanel({ retrieval }) {
  if (!retrieval) return null;
  const { semantic = [], lexical = [], fused = [], reranked, note } = retrieval;
  if (!semantic.length && !lexical.length) {
    return (
      <div className="msg-block rag">
        <div className="lbl"><Icon name="search" /> RAG Retrieval</div>
        <i>{note || 'No matches'}</i>
      </div>
    );
  }
  const Col = ({ title, items, tone }) => (
    <div className="hybrid-col">
      <div className="hybrid-col-head" style={{ color: `var(--${tone})`, borderColor: `var(--${tone})` }}>{title}</div>
      {items.length === 0 && <div className="hybrid-empty">no matches</div>}
      {items.map((r, i) => (
        <div className="hybrid-item" key={`${tone}-${r.id}`}>
          <span className="hybrid-rank">#{i + 1}</span>
          <span className="hybrid-score" style={{ color: `var(--${tone})` }}>{r.score.toFixed(3)}</span>
          <span className="hybrid-text">{r.text.slice(0, 90)}{r.text.length > 90 ? '…' : ''}</span>
        </div>
      ))}
    </div>
  );
  return (
    <div className="msg-block rag">
      <div className="lbl"><Icon name="search" /> Hybrid RAG Retrieval</div>
      <div className="hybrid-merge-note">
        Semantic + Lexical results merged via Reciprocal Rank Fusion (RRF)
        {reranked ? ', then re-scored by the LLM reranker' : ''} — full breakdown below the chat ↓
      </div>
      <div className="hybrid-grid">
        <Col title={<><Icon name="layers" /> Semantic (pgvector)</>} items={semantic} tone="blue" />
        <Col title={<><Icon name="type" /> Lexical (BM25)</>} items={lexical} tone="orange" />
        <Col title={<><Icon name="gitBranch" /> {reranked ? 'Fused (RRF)' : 'Fused (used in prompt)'}</>} items={fused} tone="purple" />
        {reranked && <Col title={<><Icon name="target" /> Reranked (used in prompt)</>} items={reranked} tone="green" />}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ Conversation --

function ToolApproveBox({ evt, onDecide }) {
  return (
    <div className="tool-approve-box">
      <div style={{ fontWeight: 700, fontSize: 12, color: 'var(--orange)', display: 'flex', alignItems: 'center', gap: 6 }}><Icon name="clock" /> Tool approval required</div>
      <div className="code">{evt.name}({JSON.stringify(evt.args)})</div>
      <div className="btn-row">
        <button className="btn reject" onClick={() => onDecide(evt.approvalId, false)}><Icon name="x" /> Reject</button>
        <button className="btn approve" onClick={() => onDecide(evt.approvalId, true)}><Icon name="check" /> Approve &amp; Execute</button>
      </div>
    </div>
  );
}

function RoundCard({ round, events, onDecide }) {
  const response = events.find((e) => e.type === 'llm_response');
  const status = response ? 'completed' : 'pending';
  const [showRaw, setShowRaw] = useState(false);
  return (
    <div className="round-card">
      <div className="round-head">
        <div className="r-title"><Icon name="bot" /> LLM Response <span className={`status-pill ${status}`}>{status}</span></div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button className="link-btn" onClick={() => setShowRaw((v) => !v)}>{showRaw ? 'Hide Raw' : 'View Raw'}</button>
          <div style={{ fontSize: 11, color: 'var(--muted)' }}>Round {round}</div>
        </div>
      </div>
      {events.map((e, i) => <EventBlock key={i} evt={e} onDecide={onDecide} />)}
      {showRaw && <pre className="raw-json">{JSON.stringify(events, null, 2)}</pre>}
    </div>
  );
}

function EventBlock({ evt, onDecide }) {
  switch (evt.type) {
    case 'llm_response':
      return (
        <div className="msg-block assistant">
          <div className="lbl"><Icon name="message" /> LLM Response {evt.cached && <Badge tone="green" on>from cache</Badge>}</div>
          {evt.content ? <Markdown text={evt.content} /> : <i>(no text — requested tool call)</i>}
        </div>
      );
    case 'tool_call_pending':
      return <ToolApproveBox evt={evt} onDecide={onDecide} />;
    case 'tool_call_auto_approved':
      return <div className="msg-block tool"><div className="lbl"><Icon name="gear" /> Auto-approved</div>{evt.name}({JSON.stringify(evt.args)})</div>;
    case 'tool_executing':
      return <div className="msg-block tool"><div className="lbl"><Icon name="gear" /> Executing {evt.name}…</div></div>;
    case 'tool_result':
      return (
        <div className="msg-block tool">
          <div className="lbl"><Icon name="checkCircle" /> Tool Result — {evt.name}</div>
          {evt.rejected ? <i>rejected by user</i> : evt.error ? <span style={{ color: 'var(--red)' }}>Error: {evt.error}</span> : <pre>{JSON.stringify(evt.result, null, 2)}</pre>}
        </div>
      );
    default:
      return null;
  }
}

function MetricTile({ v, k }) {
  return <div className="metric-tile"><div className="v">{v}</div><div className="k">{k}</div></div>;
}

function pct(v) {
  return v == null ? '—' : `${Math.round(v * 100)}%`;
}

function EvalBlock({ evaluation }) {
  if (!evaluation) return null;
  const h = evaluation.heuristics;
  return (
    <div className="msg-block eval">
      <div className="lbl"><Icon name="barChart" /> Evaluation {evaluation.ragas ? '(+ RAGAS)' : ''}</div>
      {h.latencyMs}ms · {h.rounds} round(s) · {h.totalTokens ?? '?'} tokens
      {h.avgRetrievalScore != null && <> · retrieval score {h.avgRetrievalScore.toFixed(3)}</>}

      {evaluation.ragas && !evaluation.ragas.error && (
        <div className="eval-metrics" style={{ marginTop: 8 }}>
          <MetricTile v={pct(evaluation.ragas.faithfulness)} k="Faithfulness" />
          <MetricTile v={pct(evaluation.ragas.answerRelevancy)} k="Answer Relevancy" />
          <MetricTile v={pct(evaluation.ragas.contextPrecision)} k="Context Precision" />
          <MetricTile v={pct(evaluation.ragas.contextRecall)} k="Context Recall" />
        </div>
      )}
      {evaluation.ragas?.error && <div style={{ color: 'var(--red)', marginTop: 4 }}>RAGAS eval error: {evaluation.ragas.error}</div>}
      {evaluation.ragasError && <div style={{ color: 'var(--red)', marginTop: 4 }}>RAGAS eval error: {evaluation.ragasError}</div>}

      {evaluation.judge && (
        <div style={{ marginTop: 4 }}>
          Judge: helpfulness {evaluation.judge.helpfulness ?? '—'}/5
          {evaluation.judge.groundedness != null && <>, groundedness {evaluation.judge.groundedness}/5</>}
          {evaluation.judge.notes && <div style={{ fontStyle: 'italic', marginTop: 2 }}>{evaluation.judge.notes}</div>}
        </div>
      )}
      {evaluation.judgeError && <div style={{ color: 'var(--red)' }}>Judge error: {evaluation.judgeError}</div>}
    </div>
  );
}

// ------------------------------------------------------- Radial flow graph --

function RadialFlowGraph({ flow, currentRound, useRag, useCache, useReranker }) {
  const steps = FLOW_STEPS.filter((s) => (!s.ragOnly || useRag) && (!s.cacheOnly || useCache) && (!s.rerankOnly || (useRag && useReranker)));
  const size = 300;
  const center = size / 2;
  const hubR = 46;
  const nodeR = 28;
  const spokeR = 100;

  const positions = steps.map((s, i) => {
    const angle = (-90 + (360 / steps.length) * i) * (Math.PI / 180);
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    return {
      ...s,
      x: center + spokeR * ux,
      y: center + spokeR * uy,
      // Spoke endpoints stop at the hub/node circle edges, not their centers --
      // otherwise the line's tail sits *underneath* the node and bleeds through
      // once the node fades to partial opacity in its 'idle' state.
      lineX1: center + ux * hubR,
      lineY1: center + uy * hubR,
      lineX2: center + spokeR * ux - ux * nodeR,
      lineY2: center + spokeR * uy - uy * nodeR,
    };
  });

  return (
    <div className="flow-card">
      <h3>Agent Loop Progress {currentRound ? <span className="round-tag">Round {currentRound}</span> : null}</h3>
      <div className="radial-wrap" style={{ width: size, height: size }}>
        <svg className="radial-svg" width={size} height={size}>
          {positions.map((p) => (
            <line
              key={p.key}
              x1={p.lineX1} y1={p.lineY1} x2={p.lineX2} y2={p.lineY2}
              className={`spoke ${flow[p.key]}`}
            />
          ))}
        </svg>
        <div className="radial-hub" style={{ width: hubR * 2, height: hubR * 2, left: center - hubR, top: center - hubR }}>
          <div className="hub-label">Round</div>
          <div className="hub-num">{currentRound || '–'}</div>
        </div>
        {positions.map((p) => (
          <div
            key={p.key}
            className={`radial-node ${flow[p.key]}`}
            style={{ width: nodeR * 2, height: nodeR * 2, left: p.x - nodeR, top: p.y - nodeR }}
          >
            <div className="radial-icon"><Icon name={p.icon} size={20} /></div>
            {flow[p.key] === 'done' && <div className="radial-badge done"><Icon name="check" size={11} style={{ verticalAlign: 'middle' }} /></div>}
            {flow[p.key] === 'active' && <div className="radial-badge active pulse" />}
            <div className="radial-node-label">{p.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function EvalMetrics({ evaluation }) {
  if (!evaluation) return <div className="flow-card"><h3>Evaluation</h3><div className="desc" style={{ color: 'var(--muted)' }}>Run a turn to see metrics.</div></div>;
  const h = evaluation.heuristics;
  return (
    <div className="flow-card">
      <h3>Evaluation {evaluation.ragas ? <span className="round-tag purple">RAGAS</span> : null}</h3>
      <div className="eval-metrics">
        <MetricTile v={`${h.latencyMs}ms`} k="Latency" />
        <MetricTile v={h.rounds} k="Rounds" />
        <MetricTile v={h.totalTokens ?? '—'} k="Tokens" />
        <MetricTile v={h.avgRetrievalScore != null ? h.avgRetrievalScore.toFixed(2) : '—'} k="Retrieval score" />
        {evaluation.ragas && !evaluation.ragas.error && (
          <>
            <MetricTile v={pct(evaluation.ragas.faithfulness)} k="Faithfulness" />
            <MetricTile v={pct(evaluation.ragas.answerRelevancy)} k="Answer Relevancy" />
            <MetricTile v={pct(evaluation.ragas.contextPrecision)} k="Context Precision" />
            <MetricTile v={pct(evaluation.ragas.contextRecall)} k="Context Recall" />
          </>
        )}
        {evaluation.judge && (
          <>
            <MetricTile v={`${evaluation.judge.helpfulness ?? '—'}/5`} k="Judge: helpful" />
            <MetricTile v={`${evaluation.judge.groundedness ?? '—'}/5`} k="Judge: grounded" />
          </>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------- Full-width process viz --

function hashSeed(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return h;
}

function Sparkline({ seed, bars = 28 }) {
  const values = Array.from({ length: bars }, (_, i) => 15 + (Math.abs(hashSeed(seed + ':' + i)) % 85));
  return (
    <div className="sparkline">
      {values.map((v, i) => <div key={i} className="sparkline-bar" style={{ height: `${v}%` }} />)}
    </div>
  );
}

function chunkPreviewFromText(text, chunkSize = 500, overlap = 80, maxChunks = 3) {
  const clean = text.replace(/\r\n/g, '\n').trim();
  const chunks = [];
  let start = 0;
  while (start < clean.length && chunks.length < maxChunks) {
    const end = Math.min(start + chunkSize, clean.length);
    chunks.push(clean.slice(start, end));
    if (end === clean.length) break;
    start = end - overlap;
  }
  return chunks;
}

function IngestVisualizer({ ingest, nav }) {
  if (!ingest) {
    return (
      <div className="flow-card">
        <h3><Icon name="package" /> Ingestion Pipeline</h3>
        <div className="desc" style={{ color: 'var(--muted)' }}>Ingest a document from the sidebar to see the full pipeline here.</div>
      </div>
    );
  }
  const has = (type) => ingest.timeline.some((e) => e.type === type);
  // Prefer the real chunks the server actually produced (accurate for both
  // strategies) -- fall back to a client-side guess only in the brief window
  // before rag_ingest_complete has arrived.
  const realChunks = ingest.chunksAdded;
  const chunkPreview = (realChunks || chunkPreviewFromText(ingest.text, ingest.chunkSize || 500, ingest.overlap || 80)).slice(0, 3);
  return (
    <div className="flow-card">
      <h3><span><Icon name="package" /> Ingestion Pipeline — {ingest.sourceName}</span>{nav}</h3>
      <div className="ingest-viz-grid">
        <div className={`ingest-viz-stage ${has('rag_ingest_start') ? 'done' : 'idle'}`}>
          <div className="ingest-viz-head"><Icon name="fileText" /> Raw Text <span className="desc">{ingest.text.length} chars</span></div>
          <div className="raw-text-box">{ingest.text}</div>
        </div>
        <div className="ingest-viz-arrow">→</div>
        <div className={`ingest-viz-stage ${has('rag_chunked') ? 'done' : 'idle'}`}>
          <div className="ingest-viz-head">
            <Icon name="scissors" /> Chunking
            <span className="desc">
              {ingest.chunkCount ?? '…'} chunks · {ingest.strategy || 'fixed'} · size {ingest.chunkSize ?? 500} / overlap {ingest.overlap ?? 80}
            </span>
          </div>
          {chunkPreview.map((c, i) => {
            const t = typeof c === 'string' ? c : c.text;
            return <div key={i} className={`chunk-preview chunk-tone-${i % 3}`}>{t.slice(0, 80)}{t.length > 80 ? '…' : ''}</div>;
          })}
        </div>
        <div className="ingest-viz-arrow">→</div>
        <div className={`ingest-viz-stage ${has('rag_embedded') ? 'done' : 'idle'}`}>
          <div className="ingest-viz-head"><Icon name="layers" /> Embedding <span className="desc">{ingest.embedProvider}/{ingest.embedModel}</span></div>
          <Sparkline seed={ingest.text.slice(0, 40)} />
        </div>
        <div className="ingest-viz-arrow">→</div>
        <div className={`ingest-viz-stage ${has('rag_stored') ? 'done' : 'idle'}`}>
          <div className="ingest-viz-head"><Icon name="database" /> Vector Store <span className="desc">{ingest.totalDocs ?? '…'} rows in rag_chunks</span></div>
          <div style={{ marginTop: 10 }}>
            <span className="index-badge">HNSW (semantic)</span>
            <span className="index-badge orange">GIN (lexical)</span>
          </div>
        </div>
      </div>
    </div>
  );
}

// Maps a turn's raw NDJSON event timeline onto {participants, events} for the
// generic SwimlaneDiagram -- this is what makes step *ordering* legible in a
// way the compact radial graph (current-stage-only) doesn't.
function timelineToSequence(timeline) {
  const hasCache = timeline.some((e) => e.type.startsWith('cache_'));
  const hasRag = timeline.some((e) => e.type === 'rag_start');
  const hasTools = timeline.some((e) => e.type.startsWith('tool_'));
  // llm_prompt (or a rerank call, which also hits the LLM provider) only ever
  // fires for a REAL LLM call -- a fully cache-hit turn with no reranking
  // never fires either, so the "LLM Provider" lane would be misleading to
  // show (nothing ever actually reached the provider).
  const hasLlmCall = timeline.some((e) => e.type === 'llm_prompt' || e.type === 'rerank_start');

  const participants = ['User', 'Frontend', 'Server'];
  if (hasCache) participants.push('Semantic Cache');
  if (hasRag) participants.push('Vector DB');
  if (hasLlmCall) participants.push('LLM Provider');
  if (hasTools) participants.push('Tools');

  const events = [];
  const push = (from, to, label, kind = 'call') => events.push({ from, to, label, kind });

  // Insert a full-width "Round N" divider whenever the round changes -- a turn
  // can span several LLM<->tool rounds (agent loops), and without this the
  // diagram reads as one undifferentiated stream instead of a clear sequence
  // of loop iterations.
  let lastRound = null;
  for (const e of timeline) {
    if (typeof e.round === 'number' && e.round !== lastRound) {
      events.push({ kind: 'divider', label: `Round ${e.round}` });
      lastRound = e.round;
    }
    switch (e.type) {
      case 'user_input':
        push('User', 'Frontend', 'send message');
        push('Frontend', 'Server', 'POST /api/agent/turn');
        break;
      case 'cache_check_start':
        push('Server', 'Semantic Cache', 'lookup(question)');
        break;
      case 'cache_hit':
        push('Semantic Cache', 'Server', `hit (sim=${e.score != null ? e.score.toFixed(3) : '?'})`);
        break;
      case 'cache_miss':
        push('Semantic Cache', 'Server', 'miss');
        break;
      case 'rag_start':
        push('Server', 'Vector DB', 'embed query');
        break;
      case 'rag_retrieval':
        push('Vector DB', 'Server', `semantic+lexical → fused (${e.fused?.length ?? 0})`);
        break;
      case 'rerank_start':
        push('Server', 'LLM Provider', `rerank(${e.candidateCount} candidates)`);
        break;
      case 'rerank_result':
        push('LLM Provider', 'Server', `reranked → top ${e.reranked?.length ?? 0}`);
        break;
      case 'llm_prompt':
        push('Server', 'LLM Provider', `chat(messages, tools) [round ${e.round}]`);
        break;
      case 'llm_response':
        if (e.cached) {
          // Served straight from the semantic cache -- the LLM provider was
          // never actually contacted for this response, so the arrow must
          // come from Semantic Cache, not LLM Provider.
          push('Semantic Cache', 'Server', 'cached content (LLM call skipped)');
        } else {
          push('LLM Provider', 'Server', e.toolCalls?.length ? `${e.toolCalls.length} tool call(s)` : 'content');
        }
        break;
      case 'tool_call_pending':
        push('Server', 'User', `approve ${e.name}?`);
        break;
      case 'tool_call_auto_approved':
        push('Server', 'Server', `auto-approved ${e.name}`, 'self');
        break;
      case 'tool_call_decided':
        push('User', 'Server', e.approved ? 'approved' : 'rejected');
        break;
      case 'tool_executing':
        push('Server', 'Tools', `execute ${e.name}(…)`);
        break;
      case 'tool_result':
        push('Tools', 'Server', e.error ? `error: ${e.error.slice(0, 24)}` : e.rejected ? 'rejected' : 'result', e.error ? 'error' : 'call');
        break;
      case 'eval_start':
        push('Server', 'Server', 'heuristics + judge/ragas', 'self');
        break;
      case 'eval_result':
        push('Server', 'Server', 'scores computed', 'self');
        break;
      case 'turn_complete':
        push('Server', 'Frontend', 'final response');
        push('Frontend', 'User', 'render');
        break;
      case 'error':
      case 'fatal_error':
        push('Server', 'Frontend', `error: ${(e.message || '').slice(0, 36)}`, 'error');
        break;
      default:
        break;
    }
  }
  return { participants, events };
}

function SwimlaneDiagram({ participants, events, title, nav }) {
  if (!events || !events.length) {
    return (
      <div className="flow-card swimlane-card">
        <h3>{title}</h3>
        <div className="desc" style={{ color: 'var(--muted)' }}>Send a message to see the sequence here.</div>
      </div>
    );
  }
  const colWidth = 210;
  // Margin must clear half a header box's width either side, or the first/
  // last lane's participant label overflows the SVG canvas and gets clipped
  // by foreignObject's hard edge (unlike a normal HTML overflow).
  const margin = colWidth / 2 + 10;
  const width = Math.max(560, (participants.length - 1) * colWidth + margin * 2);
  const rowHeight = 42;
  const top = 50;
  const height = top + events.length * rowHeight + 20;
  const xFor = (name) => {
    const i = participants.indexOf(name);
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
              <path d="M0,0 L8,4 L0,8 Z" fill="var(--blue)" />
            </marker>
            <marker id="swim-arrow-error" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
              <path d="M0,0 L8,4 L0,8 Z" fill="var(--red)" />
            </marker>
          </defs>
          {participants.map((p) => (
            <g key={p}>
              <line x1={xFor(p)} y1={top - 8} x2={xFor(p)} y2={height - 8} className="lifeline" />
              <foreignObject x={xFor(p) - colWidth / 2 + 4} y={0} width={colWidth - 8} height={top - 12}>
                <div className="swim-participant" style={{ whiteSpace: 'nowrap' }}>{p}</div>
              </foreignObject>
            </g>
          ))}
          {events.map((e, i) => {
            const y = top + i * rowHeight + rowHeight / 2;
            if (e.kind === 'divider') {
              return (
                <g key={i} className="swim-divider">
                  <line x1={10} y1={y} x2={width - 10} y2={y} className="swim-divider-line" />
                  <rect x={width / 2 - 46} y={y - 10} width={92} height={20} rx={10} className="swim-divider-badge" />
                  <text x={width / 2} y={y + 4} textAnchor="middle" className="swim-divider-text">{e.label}</text>
                </g>
              );
            }
            const groupClass = e.kind === 'error' ? 'swim-error' : e.kind === 'self' ? 'swim-self' : 'swim-call';
            if (e.from === e.to) {
              const x = xFor(e.from);
              return (
                <g key={i} className={groupClass}>
                  <rect x={x + 8} y={y - 9} width={40} height={18} rx={9} className="swim-self-box" />
                  <text x={x + 28} y={y + 4} textAnchor="middle" className="swim-self-text">···</text>
                  <foreignObject x={x + 54} y={y - 12} width={colWidth} height={22}>
                    <div className="swim-label">{e.label}</div>
                  </foreignObject>
                </g>
              );
            }
            const x1 = xFor(e.from), x2 = xFor(e.to);
            const marker = e.kind === 'error' ? 'url(#swim-arrow-error)' : 'url(#swim-arrow-call)';
            return (
              <g key={i} className={groupClass}>
                <line x1={x1} y1={y} x2={x2} y2={y} markerEnd={marker} className="swim-arrow-line" />
                <foreignObject x={Math.min(x1, x2)} y={y - 20} width={Math.abs(x2 - x1) || colWidth} height={18}>
                  <div className="swim-label" style={{ textAlign: 'center' }}>{e.label}</div>
                </foreignObject>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function TurnSequenceDiagram({ turn, nav }) {
  const { participants, events } = useMemo(() => timelineToSequence(turn?.timeline || []), [turn?.timeline]);
  return <SwimlaneDiagram participants={participants} events={events} title={<><Icon name="gitBranch" /> Agent Turn Sequence</>} nav={nav} />;
}

function HistoryNav({ index, total, onPrev, onNext }) {
  if (total <= 1) return null;
  return (
    <span className="viz-history-nav">
      <button className="small-btn" disabled={index <= 0} onClick={onPrev}>‹</button>
      {index + 1} / {total}
      <button className="small-btn" disabled={index >= total - 1} onClick={onNext}>›</button>
    </span>
  );
}

// ------------------------------------------------------------- Golden set --
// A small persisted collection of {question, referenceAnswer} pairs for
// repeatable RAG evaluation -- e.g. re-asking the same question across
// different chunking/topK/reranker settings and comparing scores.

function GoldenSetModal({ entries, onAdd, onDelete, onUse, onClose }) {
  const [question, setQuestion] = useState('');
  const [referenceAnswer, setReferenceAnswer] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [usingId, setUsingId] = useState(null);
  const [useErr, setUseErr] = useState('');

  const submit = async () => {
    if (!question.trim() || !referenceAnswer.trim()) return;
    setBusy(true); setErr('');
    try {
      await onAdd({ question: question.trim(), referenceAnswer: referenceAnswer.trim() });
      setQuestion(''); setReferenceAnswer('');
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };

  const handleUse = async (entry) => {
    setUsingId(entry.id); setUseErr('');
    try {
      await onUse(entry);
    } catch (e) { setUseErr(`[${entry.id}] ${e.message}`); }
    setUsingId(null);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ width: 620 }}>
        <h3><Icon name="clipboardList" /> Golden Set ({entries.length})</h3>
        <div className="desc" style={{ marginBottom: 10 }}>
          Saved question / reference-answer pairs for repeatable evaluation — "Use" fills the chat
          input and reference-answer field so you can re-run the same question after changing
          chunking, top-K, or the reranker, and compare scores.
        </div>

        <div className="field">
          <label>Question</label>
          <textarea rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="e.g. Kapan tunjangan internet tidak berlaku?" />
        </div>
        <div className="field">
          <label>Reference answer (ground truth)</label>
          <textarea rows={2} value={referenceAnswer} onChange={(e) => setReferenceAnswer(e.target.value)} placeholder="The expected/correct answer, used for the Context Recall metric" />
        </div>
        {err && <div style={{ color: 'var(--red)', fontSize: 12, marginBottom: 8 }}>{err}</div>}
        <div className="btn-row" style={{ justifyContent: 'flex-start', marginBottom: 14 }}>
          <button className="btn approve" disabled={busy || !question.trim() || !referenceAnswer.trim()} onClick={submit}>+ Add entry</button>
        </div>

        {entries.length === 0 && <div className="desc">No golden entries yet — add one above, or click "Save to golden set" on any completed answer in the chat.</div>}
        {useErr && <div style={{ color: 'var(--red)', fontSize: 12, marginBottom: 8 }}>{useErr}</div>}
        {entries.map((e) => (
          <div className="panel-card" key={e.id}>
            <div style={{ fontSize: 12.5, fontWeight: 600 }}>{e.question}</div>
            <div className="desc" style={{ marginTop: 4 }}>{e.referenceAnswer}</div>
            {e.sourceName && <div className="desc" style={{ marginTop: 4 }}>source doc: {e.sourceName}</div>}
            <div className="btn-row">
              <button className="small-btn" disabled={usingId === e.id} onClick={() => handleUse(e)}>
                {usingId === e.id ? 'Ingesting…' : 'Use'}
              </button>
              <button className="small-btn danger" onClick={() => onDelete(e.id)}>Delete</button>
            </div>
          </div>
        ))}

        <div className="btn-row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
          <button className="small-btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------- App ---

function App() {
  const [meta, setMeta] = useState({ providers: [], defaultModels: {}, tools: [], ragDocs: [] });
  const [chatProvider, setChatProvider] = useState('ollama');
  const [chatModel, setChatModel] = useState('');
  const [apiKeys, setApiKeys] = useState({ openai: '', anthropic: '', google: '' });
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState('http://localhost:11434');

  const [embedProvider, setEmbedProvider] = useState('ollama');
  const [embedModel, setEmbedModel] = useState('');
  const [useRag, setUseRag] = useState(false);
  const [ragTopK, setRagTopK] = useState(3);
  const [useReranker, setUseReranker] = useState(false);
  const [autoApprove, setAutoApprove] = useState(false);
  const [maxRounds, setMaxRounds] = useState(6);
  const [runEval, setRunEval] = useState(true);
  const [useSemanticCache, setUseSemanticCache] = useState(false);
  const [semanticCacheThreshold, setSemanticCacheThreshold] = useState(0.93);
  const [referenceAnswer, setReferenceAnswer] = useState('');
  const [showRefAnswer, setShowRefAnswer] = useState(false);

  const [tools, setTools] = useState([]);
  const [enabledTools, setEnabledTools] = useState([]);
  const [ragDocs, setRagDocs] = useState([]);
  const [goldenEntries, setGoldenEntries] = useState([]);
  const [showGoldenModal, setShowGoldenModal] = useState(false);
  const [savedGoldenTurns, setSavedGoldenTurns] = useState(() => new Set());
  const [ingestHistory, setIngestHistory] = useState([]);
  const [ingestVizIndex, setIngestVizIndex] = useState(null); // null = follow latest

  const [turns, setTurns] = useState([]);
  const [flow, setFlow] = useState(newFlowState(false, false, false));
  const [currentRound, setCurrentRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState('');
  const logRef = useRef(null);

  // Full-width process viz panel: collapsed by default, auto-expands on new
  // activity (ingest/turn start), user can toggle + drag-resize any time.
  // Only one of the two diagrams is shown at a time (vizTab), so the user can
  // focus on whichever process is actually happening.
  const [vizCollapsed, setVizCollapsed] = useState(true);
  const [vizTab, setVizTab] = useState('turn'); // 'ingest' | 'turn'
  const [vizHeight, setVizHeight] = useState(() => {
    const saved = Number(localStorage.getItem('vizHeight'));
    return saved > 100 ? saved : 420;
  });
  const vizHeightRef = useRef(vizHeight);
  const startVizResize = (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = vizHeightRef.current;
    const onMove = (ev) => {
      const next = Math.min(800, Math.max(180, startHeight + (startY - ev.clientY)));
      vizHeightRef.current = next;
      setVizHeight(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      localStorage.setItem('vizHeight', String(vizHeightRef.current));
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  useEffect(() => {
    fetch('/api/meta').then((r) => r.json()).then((m) => {
      setMeta(m);
      setTools(m.tools);
      setEnabledTools(m.tools.map((t) => t.name));
      setRagDocs(m.ragDocs);
      setGoldenEntries(m.goldenSet || []);
      setChatModel(m.defaultModels[chatProvider]?.chat || '');
      setEmbedModel(m.defaultModels[embedProvider]?.embed || '');
    });
  }, []);

  useEffect(() => setChatModel(meta.defaultModels[chatProvider]?.chat || ''), [chatProvider]);
  useEffect(() => setEmbedModel(meta.defaultModels[embedProvider]?.embed || ''), [embedProvider]);
  useEffect(() => setFlow(newFlowState(useRag, useSemanticCache, useReranker)), [useRag, useSemanticCache, useReranker]);
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [turns]);

  const chatConfig = chatProvider === 'ollama' ? { baseUrl: ollamaBaseUrl } : { apiKey: apiKeys[chatProvider] };
  const embedConfig = embedProvider === 'ollama' ? { baseUrl: ollamaBaseUrl } : { apiKey: apiKeys[embedProvider] };

  const toggleTool = (name) => {
    setEnabledTools((prev) => (prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]));
  };

  const addTool = async (tool) => {
    const res = await fetch('/api/tools', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(tool) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    setTools(data);
    setEnabledTools((prev) => [...prev, tool.name]);
  };
  const removeTool = async (name) => {
    const res = await fetch(`/api/tools/${name}`, { method: 'DELETE' });
    setTools(await res.json());
    setEnabledTools((prev) => prev.filter((n) => n !== name));
  };
  const ingestRag = async ({ text, sourceName, strategy, chunkSize, overlap }, onEvent) => {
    let finalDocs = null;
    const resolvedSourceName = sourceName || 'pasted-text';
    setVizCollapsed(false);
    setVizTab('ingest');
    setIngestVizIndex(null); // follow the new live ingest
    setIngestHistory((h) => [...h, {
      text, sourceName: resolvedSourceName, timeline: [], chunkCount: null, embedProvider, embedModel, totalDocs: null,
      strategy, chunkSize, overlap, chunksAdded: null,
    }]);
    await streamNdjson('/api/rag/ingest', { text, sourceName, embedProvider, embedModel, embedConfig, strategy, chunkSize, overlap }, (evt) => {
      onEvent(evt);
      setIngestHistory((h) => {
        if (!h.length) return h;
        const copy = [...h];
        const last = copy[copy.length - 1];
        copy[copy.length - 1] = {
          ...last,
          timeline: [...last.timeline, evt],
          chunkCount: evt.type === 'rag_chunked' ? evt.chunkCount : last.chunkCount,
          totalDocs: evt.type === 'rag_stored' ? evt.totalDocs : last.totalDocs,
          chunksAdded: evt.type === 'rag_ingest_complete' ? evt.added : last.chunksAdded,
        };
        return copy;
      });
      if (evt.type === 'rag_ingest_complete') finalDocs = evt.allDocs;
      if (evt.type === 'rag_ingest_error') throw new Error(evt.message);
    });
    if (finalDocs) setRagDocs(finalDocs);
  };
  const clearRag = async () => {
    await fetch('/api/rag/docs', { method: 'DELETE' });
    setRagDocs([]);
  };

  const addGolden = async ({ question, referenceAnswer: ref }) => {
    const res = await fetch('/api/golden', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question, referenceAnswer: ref }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    setGoldenEntries((prev) => [data, ...prev]);
  };
  const deleteGolden = async (id) => {
    await fetch(`/api/golden/${id}`, { method: 'DELETE' });
    setGoldenEntries((prev) => prev.filter((e) => e.id !== id));
  };
  const useGolden = async (entry) => {
    if (entry.sourceText && !ragDocs.some((d) => d.metadata.sourceName === entry.sourceName)) {
      await ingestRag({ text: entry.sourceText, sourceName: entry.sourceName, strategy: 'recursive', chunkSize: 400, overlap: 60 }, () => {});
    }
    setInput(entry.question);
    setReferenceAnswer(entry.referenceAnswer);
    setShowRefAnswer(true);
    setUseRag(true);
    setShowGoldenModal(false);
  };
  const saveTurnToGolden = async (turnIndex, question, finalContent) => {
    try {
      await addGolden({ question, referenceAnswer: finalContent });
      setSavedGoldenTurns((prev) => new Set(prev).add(turnIndex));
    } catch (e) {
      // Non-critical -- surface inline on the turn rather than a global error.
      setTurns((ts) => {
        const copy = [...ts];
        if (copy[turnIndex]) copy[turnIndex] = { ...copy[turnIndex], goldenSaveError: e.message };
        return copy;
      });
    }
  };

  const decide = async (approvalId, approved) => {
    await fetch(`/api/approve/${approvalId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approved }) });
  };

  const send = async () => {
    if (!input.trim() || busy) return;
    const userInput = input;
    setInput('');
    setBusy(true);
    setFlow(newFlowState(useRag, useSemanticCache, useReranker));
    setCurrentRound(0);
    setVizCollapsed(false);
    setVizTab('turn');

    const turnIndex = turns.length;
    setTurns((t) => [...t, { userInput, rounds: {}, roundOrder: [], evaluation: null, complete: false, timeline: [] }]);

    const updateTurn = (updater) => setTurns((t) => {
      const copy = [...t];
      copy[turnIndex] = updater(copy[turnIndex]);
      return copy;
    });

    const onEvent = (evt) => {
      // Generic ordered timeline, consumed by TurnSequenceDiagram -- kept
      // separate from the per-round bookkeeping below.
      updateTurn((t) => ({ ...t, timeline: [...(t.timeline || []), evt] }));

      switch (evt.type) {
        case 'user_input':
          setFlow((f) => ({ ...f, input: 'done' }));
          break;
        case 'cache_check_start':
          setFlow((f) => ({ ...f, cache: 'active' }));
          break;
        case 'cache_hit':
          setFlow((f) => ({ ...f, cache: 'done' }));
          updateTurn((t) => ({ ...t, cacheResult: { hit: true, score: evt.score } }));
          break;
        case 'cache_miss':
          setFlow((f) => ({ ...f, cache: 'done' }));
          updateTurn((t) => ({ ...t, cacheResult: { hit: false } }));
          break;
        case 'rag_start':
          setFlow((f) => ({ ...f, retrieval: 'active' }));
          break;
        case 'rag_retrieval':
          setFlow((f) => ({ ...f, retrieval: 'done' }));
          updateTurn((t) => ({ ...t, ragRetrieval: evt }));
          break;
        case 'rerank_start':
          setFlow((f) => ({ ...f, rerank: 'active' }));
          break;
        case 'rerank_result':
          setFlow((f) => ({ ...f, rerank: 'done' }));
          updateTurn((t) => ({ ...t, ragRetrieval: t.ragRetrieval ? { ...t.ragRetrieval, reranked: evt.reranked } : t.ragRetrieval }));
          break;
        case 'llm_prompt':
          setCurrentRound(evt.round);
          // Starting a new round means any tool calls from the previous round
          // finished executing (the loop only re-prompts after they resolve),
          // so mark tools "done" rather than resetting it to idle.
          setFlow((f) => ({ ...f, prompt: 'active', response: 'idle', tools: f.tools === 'active' ? 'done' : f.tools }));
          updateTurn((t) => ({
            ...t,
            roundOrder: t.roundOrder.includes(evt.round) ? t.roundOrder : [...t.roundOrder, evt.round],
            rounds: { ...t.rounds, [evt.round]: [...(t.rounds[evt.round] || []), evt] },
          }));
          break;
        case 'llm_response':
          setFlow((f) => ({ ...f, prompt: 'done', response: 'done', tools: evt.toolCalls?.length ? 'active' : f.tools }));
          updateTurn((t) => ({
            ...t,
            roundOrder: t.roundOrder.includes(evt.round) ? t.roundOrder : [...t.roundOrder, evt.round],
            rounds: { ...t.rounds, [evt.round]: [...(t.rounds[evt.round] || []), evt] },
          }));
          break;
        case 'tool_call_pending':
        case 'tool_call_auto_approved':
        case 'tool_executing':
        case 'tool_result':
          setFlow((f) => ({ ...f, tools: 'active' }));
          updateTurn((t) => ({ ...t, rounds: { ...t.rounds, [evt.round]: [...(t.rounds[evt.round] || []), evt] } }));
          break;
        case 'eval_start':
          setFlow((f) => ({ ...f, tools: f.tools === 'active' ? 'done' : f.tools, eval: 'active' }));
          break;
        case 'eval_result':
          setFlow((f) => ({ ...f, eval: 'done' }));
          updateTurn((t) => ({ ...t, evaluation: evt.evaluation }));
          break;
        case 'turn_complete':
          setFlow((f) => ({ ...f, results: 'done' }));
          updateTurn((t) => ({ ...t, complete: true, finalContent: evt.finalContent }));
          break;
        case 'error':
        case 'fatal_error':
          updateTurn((t) => ({ ...t, error: evt.message }));
          break;
      }
    };

    try {
      await streamNdjson('/api/agent/turn', {
        sessionId: 'default',
        userInput,
        chatProvider, chatModel, chatConfig,
        autoApprove,
        maxRounds,
        useRag, ragTopK, useReranker, embedProvider, embedModel, embedConfig,
        enabledTools,
        runEval,
        judgeProvider: runEval ? chatProvider : undefined,
        judgeModel: runEval ? chatModel : undefined,
        judgeConfig: runEval ? chatConfig : undefined,
        referenceAnswer: useRag && referenceAnswer.trim() ? referenceAnswer.trim() : undefined,
        useSemanticCache,
        semanticCacheThreshold,
      }, onEvent);
    } catch (e) {
      updateTurn((t) => ({ ...t, error: e.message }));
    }
    setBusy(false);
  };

  return (
    <div className="app">
      <div className="header">
        <div className="header-left">
          <img src="/logo.png" alt="AgentVizLab" className="logo-dot" />
          <div>
            <h1>AgentVizLab</h1>
            <div className="sub">Experiment. Evaluate. Elevate. — multi-provider agent, tools, hybrid RAG, reranking &amp; evaluation, visualized live</div>
          </div>
        </div>
        <div className="config-row">
          <select value={chatProvider} onChange={(e) => setChatProvider(e.target.value)}>
            {meta.providers.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <input type="text" placeholder="model" value={chatModel} onChange={(e) => setChatModel(e.target.value)} style={{ width: 170 }} />
          {chatProvider === 'ollama' ? (
            <input type="text" placeholder="Ollama base URL" value={ollamaBaseUrl} onChange={(e) => setOllamaBaseUrl(e.target.value)} style={{ width: 170 }} />
          ) : (
            <input type="text" placeholder={`${chatProvider} API key`} value={apiKeys[chatProvider] || ''} onChange={(e) => setApiKeys({ ...apiKeys, [chatProvider]: e.target.value })} style={{ width: 170 }} />
          )}
          <label className="inline"><input type="checkbox" checked={autoApprove} onChange={(e) => setAutoApprove(e.target.checked)} /> auto-approve tools</label>
          <label className="inline" title="Maximum LLM<->tool rounds before the agent loop is cut off">
            max loop
            <input
              type="number" min="1" max="25" value={maxRounds}
              onChange={(e) => setMaxRounds(Math.min(25, Math.max(1, parseInt(e.target.value, 10) || 1)))}
              style={{ width: 44, marginLeft: 4 }}
            />
          </label>
          <label className="inline"><input type="checkbox" checked={useRag} onChange={(e) => setUseRag(e.target.checked)} /> RAG</label>
          {useRag && (
            <label className="inline" title="How many chunks to retrieve per branch (semantic/lexical) before RRF fusion">
              top-K
              <input
                type="number" min="1" max="20" value={ragTopK}
                onChange={(e) => setRagTopK(Math.min(20, Math.max(1, parseInt(e.target.value, 10) || 1)))}
                style={{ width: 44, marginLeft: 4 }}
              />
            </label>
          )}
          {useRag && (
            <label className="inline" title="Re-score the hybrid-retrieved candidates with an LLM call before using them as context">
              <input type="checkbox" checked={useReranker} onChange={(e) => setUseReranker(e.target.checked)} /> reranker
            </label>
          )}
          <label className="inline"><input type="checkbox" checked={useSemanticCache} onChange={(e) => setUseSemanticCache(e.target.checked)} /> semantic cache</label>
          {useSemanticCache && (
            <label className="inline" title="Cosine similarity threshold for a cache hit (0-1). Lower = more lenient / more hits on reworded questions.">
              threshold
              <input
                type="number" min="0.5" max="1" step="0.01" value={semanticCacheThreshold}
                onChange={(e) => setSemanticCacheThreshold(Math.min(1, Math.max(0.5, parseFloat(e.target.value) || 0.93)))}
                style={{ width: 54, marginLeft: 4 }}
              />
            </label>
          )}
          <label className="inline"><input type="checkbox" checked={runEval} onChange={(e) => setRunEval(e.target.checked)} /> evaluation</label>
          <button className="small-btn" onClick={() => setShowGoldenModal(true)}><Icon name="clipboardList" /> Golden Set ({goldenEntries.length})</button>
        </div>
      </div>

      {showGoldenModal && (
        <GoldenSetModal entries={goldenEntries} onAdd={addGolden} onDelete={deleteGolden} onUse={useGolden} onClose={() => setShowGoldenModal(false)} />
      )}

      {useRag && (
        <div className="ref-answer-bar">
          <button className="link-btn" onClick={() => setShowRefAnswer((v) => !v)}>
            {showRefAnswer ? '▾' : '▸'} Optional: reference answer (enables Context Recall metric)
          </button>
          {showRefAnswer && (
            <input
              type="text"
              placeholder="Ground-truth answer to compare retrieved context against…"
              value={referenceAnswer}
              onChange={(e) => setReferenceAnswer(e.target.value)}
              style={{ width: '100%', marginTop: 6 }}
            />
          )}
        </div>
      )}

      <div className="body">
        <div className="sidebar">
          <ToolsPanel tools={tools} enabled={enabledTools} onToggle={toggleTool} onAdd={addTool} onRemove={removeTool} />
          <RagPanel docs={ragDocs} config={{ embedProvider, embedModel }} onIngest={ingestRag} onClear={clearRag} />
          <h2>Embedding Provider</h2>
          <div className="panel-card">
            <select value={embedProvider} onChange={(e) => setEmbedProvider(e.target.value)} style={{ width: '100%', marginBottom: 10 }}>
              {meta.providers.filter((p) => p !== 'anthropic').map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
            <input type="text" placeholder="embedding model" value={embedModel} onChange={(e) => setEmbedModel(e.target.value)} style={{ width: '100%' }} />
          </div>
        </div>

        <div className="main">
          <div className="log-panel">
            <div className="log-scroll" ref={logRef}>
              {turns.length === 0 && <div className="empty-state">Send a message below to start the agent loop.</div>}
              {turns.map((t, i) => (
                <React.Fragment key={i}>
                  <div className="msg-block user"><div className="lbl"><Icon name="user" /> User Input</div>{t.userInput}</div>
                  {t.cacheResult && (
                    <div className="msg-block tool">
                      <div className="lbl"><Icon name="zap" /> Semantic Cache</div>
                      {t.cacheResult.hit ? <span style={{ color: 'var(--green)', fontWeight: 700 }}>HIT (sim={t.cacheResult.score?.toFixed(3)}) — LLM call skipped</span> : <span style={{ color: 'var(--muted)' }}>MISS — calling LLM</span>}
                    </div>
                  )}
                  {t.ragRetrieval && <HybridRetrievalPanel retrieval={t.ragRetrieval} />}
                  {t.roundOrder.map((r) => <RoundCard key={r} round={r} events={t.rounds[r]} onDecide={decide} />)}
                  {t.complete && !t.error && t.finalContent && (
                    <div className="btn-row" style={{ marginBottom: 8 }}>
                      <button className="small-btn" disabled={savedGoldenTurns.has(i)} onClick={() => saveTurnToGolden(i, t.userInput, t.finalContent)}>
                        {savedGoldenTurns.has(i) ? <><Icon name="checkCircle" /> Saved to golden set</> : <><Icon name="star" /> Save to golden set</>}
                      </button>
                      {t.goldenSaveError && <span style={{ color: 'var(--red)', fontSize: 11 }}>{t.goldenSaveError}</span>}
                    </div>
                  )}
                  {t.evaluation && <EvalBlock evaluation={t.evaluation} />}
                  {t.error && <div className="msg-block tool" style={{ background: 'var(--red-bg)', color: 'var(--red)' }}><div className="lbl"><Icon name="alertTriangle" /> Error</div>{t.error}</div>}
                </React.Fragment>
              ))}
            </div>
            <div className="chat-input-bar">
              <input
                placeholder="Ask the agent something…"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && send()}
                disabled={busy}
              />
              <button onClick={send} disabled={busy || !input.trim()}>{busy ? 'Running…' : 'Send'}</button>
            </div>
          </div>

          <div className="right-col">
            <RadialFlowGraph flow={flow} currentRound={currentRound} useRag={useRag} useCache={useSemanticCache} useReranker={useReranker} />
            <EvalMetrics evaluation={turns[turns.length - 1]?.evaluation} />
          </div>
        </div>
      </div>

      <div className={`viz-full-width ${vizCollapsed ? 'collapsed' : ''}`} style={vizCollapsed ? undefined : { height: vizHeight }}>
        <div className="viz-resize-handle" onMouseDown={startVizResize} />
        <div className="viz-header-bar">
          <span className="viz-header-title">Process Visualizations</span>
          <button className="link-btn" onClick={() => setVizCollapsed((c) => !c)}>
            {vizCollapsed ? '▸ Expand' : '▾ Collapse'}
          </button>
        </div>
        {!vizCollapsed && (
          <div className="viz-content">
            <div className="viz-tabs">
              <button className={`viz-tab ${vizTab === 'ingest' ? 'active' : ''}`} onClick={() => setVizTab('ingest')}>
                <Icon name="package" /> Ingestion Pipeline
              </button>
              <button className={`viz-tab ${vizTab === 'turn' ? 'active' : ''}`} onClick={() => setVizTab('turn')}>
                <Icon name="gitBranch" /> Agent Turn Sequence
              </button>
            </div>
            {vizTab === 'ingest' ? (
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
            ) : (
              // Always the current/latest turn -- a turn can itself contain many
              // rounds (agent loops), which is what the round dividers inside the
              // diagram are for. No separate cross-turn history nav here.
              <TurnSequenceDiagram turn={turns.length ? turns[turns.length - 1] : null} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);
