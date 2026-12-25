/* Dual-compatible browser (window.AgentVizUtils) & Node (module.exports) utilities. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.AgentVizUtils = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function clampNumber(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function pct(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    return `${Math.round(Number(v) * 100)}%`;
  }

  function formatLatency(ms) {
    if (ms == null || !Number.isFinite(Number(ms))) return '—';
    const n = Math.max(0, Number(ms));
    if (n === 0) return '0ms';
    if (n < 1) return '<1ms';
    if (n < 1000) return `${Math.round(n)}ms`;
    return `${(n / 1000).toFixed(2)}s`;
  }

  function formatTokens(n) {
    if (n == null || !Number.isFinite(Number(n))) return '—';
    return Math.round(Number(n)).toLocaleString('en-US');
  }

  function formatCost(usd) {
    if (usd == null || !Number.isFinite(Number(usd))) return '—';
    const n = Number(usd);
    if (n === 0) return '$0.0000';
    if (n < 0.0001) return '<$0.0001';
    return `$${n.toFixed(4)}`;
  }

  function scoreTone(v, scale = 1) {
    if (v == null || !Number.isFinite(Number(v))) return 'muted';
    const ratio = Number(v) / (scale || 1);
    if (ratio >= 0.8) return 'green';
    if (ratio >= 0.55) return 'orange';
    return 'red';
  }

  function isSafeUrl(url) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  // Inline Markdown tokenizer. Parses inline code FIRST so symbols inside
  // backticks never trigger formatting, and enforces word boundaries on `_`
  // so identifiers like `rag_chunks` or `ts_rank_cd` are never italicized.
  function parseInline(text) {
    if (!text) return [];
    const tokens = [];
    const pattern =
      /(`[^`\n]+`)|(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))|(\*\*([^*\n]+)\*\*)|((?<![\w])__([^_\n]+)__(?![\w]))|(\*([^*\n]+)\*)|((?<![\w])_([^_\n]+)_(?![\w]))/g;

    let lastIndex = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      if (match.index > lastIndex) {
        tokens.push({ type: 'text', value: text.slice(lastIndex, match.index) });
      }
      if (match[1] !== undefined) {
        tokens.push({ type: 'code', value: match[1].slice(1, -1) });
      } else if (match[2] !== undefined) {
        const href = match[4];
        if (isSafeUrl(href)) {
          tokens.push({ type: 'link', label: match[3], href });
        } else {
          tokens.push({ type: 'text', value: match[2] });
        }
      } else if (match[5] !== undefined) {
        tokens.push({ type: 'strong', value: match[6] });
      } else if (match[7] !== undefined) {
        tokens.push({ type: 'strong', value: match[8] });
      } else if (match[9] !== undefined) {
        tokens.push({ type: 'em', value: match[10] });
      } else if (match[11] !== undefined) {
        tokens.push({ type: 'em', value: match[12] });
      }
      lastIndex = pattern.lastIndex;
    }
    if (lastIndex < text.length) {
      tokens.push({ type: 'text', value: text.slice(lastIndex) });
    }
    return tokens;
  }

  function isTableRow(line) {
    const t = line.trim();
    return t.startsWith('|') && t.endsWith('|') && t.length > 2;
  }

  function isTableSeparator(line) {
    const t = line.trim();
    if (!isTableRow(t)) return false;
    const cells = t.slice(1, -1).split('|').map((c) => c.trim());
    return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
  }

  function splitTableCells(line) {
    return line
      .trim()
      .slice(1, -1)
      .split('|')
      .map((c) => c.trim());
  }

  function parseMarkdown(text) {
    if (!text) return [];
    const lines = String(text).replace(/\r\n/g, '\n').split('\n');
    const blocks = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      // Fenced code block
      const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+-]*)\s*$/);
      if (fenceMatch) {
        const lang = fenceMatch[1] || '';
        const codeLines = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1; // consume closing fence
        blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
        continue;
      }

      if (trimmed === '') {
        i += 1;
        continue;
      }

      // Horizontal rule
      if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
        blocks.push({ type: 'hr' });
        i += 1;
        continue;
      }

      // Heading
      const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
      if (headingMatch) {
        blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingMatch[2] });
        i += 1;
        continue;
      }

      // GFM Table
      if (i + 1 < lines.length && isTableRow(line) && isTableSeparator(lines[i + 1])) {
        const headers = splitTableCells(line);
        const rows = [];
        i += 2;
        while (i < lines.length && isTableRow(lines[i])) {
          rows.push(splitTableCells(lines[i]));
          i += 1;
        }
        blocks.push({ type: 'table', headers, rows });
        continue;
      }

      // Blockquote
      if (trimmed.startsWith('>')) {
        const qLines = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          qLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i += 1;
        }
        blocks.push({ type: 'blockquote', lines: qLines });
        continue;
      }

      // Unordered list
      if (/^[-*+]\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length) {
          const t = lines[i].trim();
          const m = t.match(/^[-*+]\s+(.*)/);
          if (!m) break;
          items.push(m[1]);
          i += 1;
        }
        blocks.push({ type: 'ul', items });
        continue;
      }

      // Ordered list
      if (/^\d+\.\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length) {
          const t = lines[i].trim();
          const m = t.match(/^\d+\.\s+(.*)/);
          if (!m) break;
          items.push(m[1]);
          i += 1;
        }
        blocks.push({ type: 'ol', items });
        continue;
      }

      // Paragraph (collect consecutive non-special lines)
      const pLines = [line];
      i += 1;
      while (i < lines.length) {
        const next = lines[i];
        const nt = next.trim();
        if (
          nt === '' ||
          /^```/.test(nt) ||
          /^(#{1,4})\s+/.test(nt) ||
          /^(?:---+|\*\*\*+|___+)$/.test(nt) ||
          nt.startsWith('>') ||
          /^[-*+]\s+/.test(nt) ||
          /^\d+\.\s+/.test(nt) ||
          (i + 1 < lines.length && isTableRow(next) && isTableSeparator(lines[i + 1]))
        ) {
          break;
        }
        pLines.push(next);
        i += 1;
      }
      blocks.push({ type: 'paragraph', text: pLines.join('\n') });
    }

    return blocks;
  }

  function chunkPreviewFromText(text, chunkSize = 500, overlap = 80, maxChunks = 3) {
    const clean = String(text || '').replace(/\r\n/g, '\n').trim();
    if (!clean) return [];
    const safeSize = Math.max(1, Math.min(10000, parseInt(chunkSize, 10) || 500));
    const parsedOverlap = parseInt(overlap, 10);
    const safeOverlap = Math.max(0, Math.min(Number.isFinite(parsedOverlap) ? parsedOverlap : 80, safeSize - 1));
    const step = Math.max(1, safeSize - safeOverlap);

    const chunks = [];
    let start = 0;
    while (start < clean.length && chunks.length < maxChunks) {
      const end = Math.min(start + safeSize, clean.length);
      chunks.push(clean.slice(start, end));
      if (end === clean.length) break;
      start += step;
    }
    return chunks;
  }

  function durSuffix(ms) {
    if (ms == null || !Number.isFinite(Number(ms))) return '';
    return ` (${formatLatency(ms)})`;
  }

  function timelineToSequence(timeline = []) {
    const hasRag = timeline.some((e) => e.type === 'rag_start');
    const hasCache = timeline.some((e) => e.type && e.type.startsWith('cache_'));
    const hasLlmCall = timeline.some((e) => e.type === 'llm_prompt' || e.type === 'rerank_start');
    const hasTools = timeline.some((e) => e.type === 'tool_executing' || (e.type === 'tool_result' && !e.rejected));
    const hasEval = timeline.some((e) => e.type === 'eval_start' || e.type === 'eval_result');

    const participants = ['User', 'Frontend', 'Server'];
    if (hasRag) participants.push('Vector DB');
    if (hasCache) participants.push('Semantic Cache');
    if (hasLlmCall) participants.push('LLM Provider');
    if (hasTools) participants.push('Tools');
    if (hasEval) participants.push('Evaluator');

    const events = [];
    const push = (from, to, label, kind = 'call', rawEvent = null, eventIndex = -1) => {
      events.push({ from, to, label, kind, rawEvent, eventIndex });
    };

    let lastRound = null;
    timeline.forEach((e, idx) => {
      if (typeof e.round === 'number' && e.round !== lastRound) {
        events.push({ kind: 'divider', label: `Round ${e.round}`, rawEvent: e, eventIndex: idx });
        lastRound = e.round;
      }
      switch (e.type) {
        case 'user_input':
          push('User', 'Frontend', 'send prompt', 'call', e, idx);
          push('Frontend', 'Server', 'POST /api/agent/turn', 'call', e, idx);
          break;
        case 'rag_start':
          push('Server', 'Vector DB', 'hybrid search', 'call', e, idx);
          break;
        case 'rag_retrieval':
          push('Vector DB', 'Server', `fused ${e.fused?.length ?? 0} doc(s)${durSuffix(e.durationMs)}`, 'call', e, idx);
          break;
        case 'rerank_start':
          push('Server', 'LLM Provider', `rerank(${e.candidateCount})`, 'call', e, idx);
          break;
        case 'rerank_result':
          push('LLM Provider', 'Server', `top ${e.reranked?.length ?? 0}${durSuffix(e.durationMs)}`, 'call', e, idx);
          break;
        case 'cache_check_start':
          push('Server', 'Semantic Cache', 'lookup(key)', 'call', e, idx);
          break;
        case 'cache_hit':
          push(
            'Semantic Cache',
            'Server',
            `HIT sim=${e.score != null ? Number(e.score).toFixed(3) : '?'}${durSuffix(e.durationMs)}`,
            'call',
            e,
            idx
          );
          break;
        case 'cache_miss':
          push('Semantic Cache', 'Server', `MISS${durSuffix(e.durationMs)}`, 'call', e, idx);
          break;
        case 'cache_stored':
          push('Server', 'Semantic Cache', 'store entry', 'call', e, idx);
          break;
        case 'cache_warning':
          push('Semantic Cache', 'Server', (e.message || 'cache warning').slice(0, 34), 'warn', e, idx);
          break;
        case 'llm_prompt':
          push('Server', 'LLM Provider', `chat [R${e.round}]`, 'call', e, idx);
          break;
        case 'llm_response':
          if (e.cached) {
            push('Semantic Cache', 'Server', 'replayed cached answer', 'call', e, idx);
          } else {
            const label = e.toolCalls?.length
              ? `${e.toolCalls.length} tool call(s)${durSuffix(e.durationMs)}`
              : `content${durSuffix(e.durationMs)}`;
            push('LLM Provider', 'Server', label, 'call', e, idx);
          }
          break;
        case 'tool_call_pending':
          push('Server', 'User', `approve ${e.name}?`, 'warn', e, idx);
          break;
        case 'tool_call_auto_approved':
          push('Server', 'Server', `auto-approved ${e.name}`, 'self', e, idx);
          break;
        case 'tool_call_decided':
          if (e.cancelled) {
            push('User', 'Server', 'cancelled', 'error', e, idx);
          } else {
            push('User', 'Server', e.approved ? 'approved' : 'rejected', e.approved ? 'call' : 'warn', e, idx);
          }
          break;
        case 'tool_executing':
          push('Server', 'Tools', `exec ${e.name}()`, 'call', e, idx);
          break;
        case 'tool_result':
          if (e.rejected) {
            push('Server', 'Server', `skipped ${e.name} (rejected)`, 'self', e, idx);
          } else if (e.error) {
            push('Tools', 'Server', `err: ${String(e.error).slice(0, 24)}`, 'error', e, idx);
          } else {
            push('Tools', 'Server', `result${durSuffix(e.durationMs)}`, 'call', e, idx);
          }
          break;
        case 'max_rounds_reached':
          push('Server', 'Server', `max rounds (${e.maxRounds})`, 'warn', e, idx);
          break;
        case 'eval_start':
          push('Server', 'Evaluator', 'heuristics + judge/RAGAS', 'call', e, idx);
          break;
        case 'eval_result':
          push('Evaluator', 'Server', `scores ready${durSuffix(e.durationMs)}`, 'call', e, idx);
          break;
        case 'turn_complete':
          push('Server', 'Frontend', 'turn_complete', 'call', e, idx);
          push('Frontend', 'User', 'render', 'call', e, idx);
          break;
        case 'turn_cancelled':
          push('Server', 'Frontend', 'cancelled', 'warn', e, idx);
          break;
        case 'error':
        case 'fatal_error':
          push('Server', 'Frontend', `error: ${String(e.message || '').slice(0, 34)}`, 'error', e, idx);
          break;
        default:
          break;
      }
    });

    return { participants, events };
  }

  function computeRoundStatus(events = [], turnComplete = false, turnError = null) {
    const hasError = events.some((e) => e.type === 'error' || e.type === 'fatal_error');
    const hasResponse = events.some((e) => e.type === 'llm_response');
    if (hasError || (turnError && !hasResponse)) return 'error';

    if (!turnComplete && !turnError) {
      const decidedIds = new Set(events.filter((e) => e.type === 'tool_call_decided').map((e) => e.approvalId));
      const waitingApproval = events.some((e) => e.type === 'tool_call_pending' && !decidedIds.has(e.approvalId));
      if (waitingApproval) return 'waiting_approval';

      const resultIds = new Set(events.filter((e) => e.type === 'tool_result').map((e) => e.approvalId));
      const runningTool = events.some((e) => e.type === 'tool_executing' && !resultIds.has(e.approvalId));
      if (runningTool) return 'running_tools';
    }

    if (hasResponse) return 'completed';
    return turnComplete ? 'completed' : 'running';
  }

  function computeOverallRagas(ragas) {
    if (!ragas || ragas.error || ragas.skipped) return null;
    const vals = [ragas.faithfulness, ragas.answerRelevancy, ragas.contextPrecision, ragas.contextRecall]
      .filter((v) => v != null && Number.isFinite(Number(v)))
      .map(Number);
    if (!vals.length) return null;
    return vals.reduce((s, n) => s + n, 0) / vals.length;
  }

  // Approximate USD pricing per 1M tokens (input, output).
  const PRICING_PER_M = [
    { match: /gpt-4\.1-nano/i, in: 0.1, out: 0.4 },
    { match: /gpt-4\.1-mini/i, in: 0.4, out: 1.6 },
    { match: /gpt-4\.1/i, in: 2.0, out: 8.0 },
    { match: /gpt-4o-mini/i, in: 0.15, out: 0.6 },
    { match: /gpt-4o/i, in: 2.5, out: 10.0 },
    { match: /o4-mini|o3-mini/i, in: 1.1, out: 4.4 },
    { match: /claude-opus/i, in: 15.0, out: 75.0 },
    { match: /claude-(?:sonnet-4|3-5-sonnet|3-7-sonnet)/i, in: 3.0, out: 15.0 },
    { match: /claude-.*haiku/i, in: 0.8, out: 4.0 },
    { match: /gemini-2\.5-pro/i, in: 1.25, out: 10.0 },
    { match: /gemini-2\.5-flash/i, in: 0.15, out: 0.6 },
    { match: /gemini-2\.0-flash/i, in: 0.1, out: 0.4 },
    { match: /gemini-1\.5-pro/i, in: 1.25, out: 5.0 },
    { match: /gemini-1\.5-flash/i, in: 0.075, out: 0.3 },
  ];

  function estimateCost(provider, model, promptTokens, completionTokens) {
    if (promptTokens === 0 && completionTokens === 0) return 0;
    if (provider === 'ollama') return 0;
    if (promptTokens == null && completionTokens == null) return null;
    const rule = PRICING_PER_M.find((r) => r.match.test(String(model || '')));
    if (!rule) return null;
    const inputUsd = ((Number(promptTokens) || 0) / 1e6) * rule.in;
    const outputUsd = ((Number(completionTokens) || 0) / 1e6) * rule.out;
    return inputUsd + outputUsd;
  }

  return {
    clampNumber,
    pct,
    formatLatency,
    formatTokens,
    formatCost,
    scoreTone,
    isSafeUrl,
    parseInline,
    parseMarkdown,
    chunkPreviewFromText,
    timelineToSequence,
    computeRoundStatus,
    computeOverallRagas,
    estimateCost,
  };
});
