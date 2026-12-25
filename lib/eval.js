// Post-turn evaluation. Three tiers:
//  1. Always-on heuristic metrics (free, instant): latency, stage timings, token usage, rounds, retrieval quality.
//  2. Generic LLM-as-judge (helpfulness/groundedness) -- runs whenever a judge is configured.
//  3. Real RAGAS metrics (faithfulness, answer relevancy, context precision, context recall) --
//     runs additionally on RAG turns, via the actual Python `ragas` package (scripts/ragas_eval.py).

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const providers = require('../providers');

const DEFAULT_RAGAS_TIMEOUT_MS = 90000;
const RAGAS_SCRIPT = path.join(__dirname, '..', 'scripts', 'ragas_eval.py');

function heuristics({ startedAt, endedAt, rounds, usageTotals, savedUsage, timings, retrievalResults }) {
  const latencyMs = Math.max(0, endedAt - startedAt);
  const avgRetrievalScore = retrievalResults?.length
    ? retrievalResults.reduce((s, r) => s + (r.score || 0), 0) / retrievalResults.length
    : null;
  return {
    latencyMs,
    rounds,
    totalTokens: usageTotals.totalTokens,
    promptTokens: usageTotals.promptTokens,
    completionTokens: usageTotals.completionTokens,
    savedUsage: savedUsage || null,
    timings: timings || null,
    avgRetrievalScore,
  };
}

// Balanced brace JSON extractor that handles markdown fences and trailing prose.
function extractJsonObject(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const cleaned = text.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();

  // Fast path: whole cleaned text is valid JSON.
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // Fall through to balanced scan.
  }

  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        const candidate = cleaned.slice(start, i + 1);
        try {
          const parsed = JSON.parse(candidate);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        } catch {
          // Keep scanning for a subsequent valid object.
        }
        start = -1;
      }
    }
  }
  return null;
}

function clampJudgeScore(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.min(5, Math.max(1, Math.round(n * 10) / 10));
}

async function llmJudge({ judgeProvider, judgeModel, judgeConfig, userInput, finalResponse, retrievedContext, signal }) {
  const contextBlock = retrievedContext?.length
    ? `\n\nRetrieved context used:\n${retrievedContext.map((r, i) => `[${i + 1}] ${r.text}`).join('\n')}`
    : '';
  const prompt = [
    {
      role: 'system',
      content:
        'You are a strict evaluator of AI agent responses. Score the response from 1-5 on helpfulness and, ' +
        'if context was provided, on groundedness (did it stick to the given context, no fabrication). ' +
        'Reply ONLY with compact JSON: {"helpfulness": <1-5>, "groundedness": <1-5 or null>, "notes": "<one short sentence>"}',
    },
    {
      role: 'user',
      content: `User asked: ${userInput}\n\nAgent's final response: ${finalResponse}${contextBlock}`,
    },
  ];
  const result = await providers.chat(judgeProvider, {
    model: judgeModel,
    messages: prompt,
    tools: [],
    config: judgeConfig,
    temperature: 0,
    signal,
  });
  const parsed = extractJsonObject(result.content);
  if (!parsed) {
    return {
      helpfulness: null,
      groundedness: null,
      notes: 'Judge response was not valid JSON: ' + String(result.content || '').slice(0, 200),
    };
  }
  return {
    helpfulness: clampJudgeScore(parsed.helpfulness),
    groundedness: retrievedContext?.length ? clampJudgeScore(parsed.groundedness) : (parsed.groundedness == null ? null : clampJudgeScore(parsed.groundedness)),
    notes: typeof parsed.notes === 'string' ? parsed.notes : '',
  };
}

function getPythonBin() {
  return process.env.RAGAS_PYTHON_BIN || 'python3';
}

function checkRagasStatus() {
  const pythonBin = getPythonBin();
  const isPath = pythonBin.includes(path.sep) || pythonBin.startsWith('.');
  const resolved = isPath ? path.resolve(pythonBin) : pythonBin;
  const binExists = isPath ? fs.existsSync(resolved) : true;
  return {
    available: binExists && fs.existsSync(RAGAS_SCRIPT),
    pythonBin,
    scriptExists: fs.existsSync(RAGAS_SCRIPT),
    note: binExists
      ? null
      : `Configured RAGAS_PYTHON_BIN (${pythonBin}) not found. Create .venv-ragas and install requirements.txt.`,
  };
}

function runRagasScript(payload, { timeoutMs } = {}) {
  const parsedTimeout = parseInt(process.env.RAGAS_TIMEOUT_MS || String(DEFAULT_RAGAS_TIMEOUT_MS), 10);
  const effectiveTimeout = Math.max(5000, Number(timeoutMs) || (Number.isFinite(parsedTimeout) ? parsedTimeout : DEFAULT_RAGAS_TIMEOUT_MS));

  return new Promise((resolve, reject) => {
    const pythonBin = getPythonBin();
    let settled = false;
    let timer = null;

    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(arg);
    };

    const child = spawn(pythonBin, [RAGAS_SCRIPT]);
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdin.on('error', () => {
      // Ignore EPIPE if Python exits before consuming stdin.
    });

    timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(reject, new Error(`ragas_eval.py timed out after ${effectiveTimeout}ms`));
    }, effectiveTimeout);
    timer.unref?.();

    child.on('error', (err) => {
      if (err.code === 'ENOENT') {
        finish(reject, new Error(`"${pythonBin}" not found -- see README for the ragas Python venv setup (RAGAS_PYTHON_BIN).`));
      } else {
        finish(reject, err);
      }
    });

    child.on('close', () => {
      const lastLine = stdout.trim().split('\n').filter(Boolean).pop();
      if (!lastLine) {
        finish(reject, new Error(`ragas_eval.py produced no output. stderr: ${stderr.slice(-500)}`));
        return;
      }
      try {
        const parsed = JSON.parse(lastLine);
        if (parsed.error) {
          finish(reject, new Error(`${parsed.error}${stderr ? ` (stderr: ${stderr.slice(-500)})` : ''}`));
        } else {
          finish(resolve, parsed);
        }
      } catch {
        finish(reject, new Error(`ragas_eval.py returned non-JSON output: "${lastLine.slice(0, 200)}" (stderr: ${stderr.slice(-500)})`));
      }
    });

    try {
      child.stdin.write(JSON.stringify(payload));
      child.stdin.end();
    } catch {
      // Close/error handlers will report failure.
    }
  });
}

async function ragasEval({
  judgeProvider,
  judgeModel,
  judgeConfig,
  embedProvider,
  embedModel,
  embedConfig,
  userInput,
  finalResponse,
  retrievedContext,
  referenceAnswer,
}) {
  const judgeCreds = providers.resolveCreds(judgeProvider, judgeConfig);
  const embedCreds = embedProvider ? providers.resolveCreds(embedProvider, embedConfig) : {};

  const payload = {
    question: userInput,
    contexts: (retrievedContext || []).map((r) => r.text),
    answer: finalResponse,
    groundTruth: referenceAnswer && referenceAnswer.trim() ? referenceAnswer.trim() : null,
    judgeProvider,
    judgeModel,
    judgeApiKey: judgeCreds.apiKey,
    judgeBaseUrl: judgeCreds.baseUrl,
    embedProvider: embedProvider || null,
    embedModel: embedModel || null,
    embedApiKey: embedCreds.apiKey,
    embedBaseUrl: embedCreds.baseUrl,
  };

  return runRagasScript(payload);
}

module.exports = {
  heuristics,
  llmJudge,
  ragasEval,
  extractJsonObject,
  checkRagasStatus,
  runRagasScript,
};
