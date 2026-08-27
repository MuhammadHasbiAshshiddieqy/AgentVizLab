// Post-turn evaluation. Two tiers:
//  1. Always-on heuristic metrics (free, instant): latency, token usage, rounds, retrieval quality.
//  2. Generic LLM-as-judge (helpfulness/groundedness) -- runs whenever a judge is configured,
//     regardless of RAG.
//  3. Real RAGAS metrics (faithfulness, answer relevancy, context precision, context recall) --
//     runs additionally on RAG turns, via the actual Python `ragas` package (scripts/ragas_eval.py),
//     not a JS approximation.

const path = require('path');
const { spawn } = require('child_process');
const providers = require('./../providers');

function heuristics({ startedAt, endedAt, rounds, usageTotals, retrievalResults }) {
  const latencyMs = endedAt - startedAt;
  const avgRetrievalScore = retrievalResults?.length
    ? retrievalResults.reduce((s, r) => s + (r.score || 0), 0) / retrievalResults.length
    : null;
  return {
    latencyMs,
    rounds,
    totalTokens: usageTotals.totalTokens,
    promptTokens: usageTotals.promptTokens,
    completionTokens: usageTotals.completionTokens,
    avgRetrievalScore,
  };
}

async function llmJudge({ judgeProvider, judgeModel, judgeConfig, userInput, finalResponse, retrievedContext }) {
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
  const result = await providers.chat(judgeProvider, { model: judgeModel, messages: prompt, tools: [], config: judgeConfig });
  try {
    const match = result.content.match(/\{[\s\S]*\}/);
    return JSON.parse(match ? match[0] : result.content);
  } catch {
    return { helpfulness: null, groundedness: null, notes: 'Judge response was not valid JSON: ' + result.content.slice(0, 200) };
  }
}

// Resolves the actual API key/base URL a provider will use, mirroring
// providers/index.js's resolveProvider() -- the Python subprocess has no access to
// this Node process's env, so credentials must be resolved here and passed in.
function resolveCreds(providerName, config = {}) {
  if (providerName === 'openai') return { apiKey: config.apiKey || process.env.OPENAI_API_KEY, baseUrl: null };
  if (providerName === 'anthropic') return { apiKey: config.apiKey || process.env.ANTHROPIC_API_KEY, baseUrl: null };
  if (providerName === 'ollama') return { apiKey: null, baseUrl: config.baseUrl || process.env.OLLAMA_BASE_URL || 'http://localhost:11434' };
  if (providerName === 'google') return { apiKey: config.apiKey || process.env.GOOGLE_API_KEY, baseUrl: null };
  return { apiKey: null, baseUrl: null };
}

const RAGAS_SCRIPT = path.join(__dirname, '..', 'scripts', 'ragas_eval.py');

function runRagasScript(payload) {
  return new Promise((resolve, reject) => {
    const pythonBin = process.env.RAGAS_PYTHON_BIN || 'python3';
    const child = spawn(pythonBin, [RAGAS_SCRIPT]);

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });

    child.on('error', (err) => {
      if (err.code === 'ENOENT') {
        reject(new Error(`"${pythonBin}" not found -- see README for the ragas Python venv setup (RAGAS_PYTHON_BIN).`));
      } else {
        reject(err);
      }
    });

    child.on('close', () => {
      const lastLine = stdout.trim().split('\n').filter(Boolean).pop();
      if (!lastLine) {
        reject(new Error(`ragas_eval.py produced no output. stderr: ${stderr.slice(-500)}`));
        return;
      }
      try {
        const parsed = JSON.parse(lastLine);
        if (parsed.error) {
          reject(new Error(`${parsed.error} (stderr: ${stderr.slice(-500)})`));
        } else {
          resolve(parsed);
        }
      } catch {
        reject(new Error(`ragas_eval.py returned non-JSON output: "${lastLine.slice(0, 200)}" (stderr: ${stderr.slice(-500)})`));
      }
    });

    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
}

/**
 * Real RAGAS evaluation for a RAG turn: faithfulness, answer relevancy, context
 * precision (reference-free), and (if a reference answer is supplied) context
 * recall -- computed by the actual `ragas` Python package via
 * scripts/ragas_eval.py, not a JS approximation.
 */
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
  const judgeCreds = resolveCreds(judgeProvider, judgeConfig);
  const embedCreds = embedProvider ? resolveCreds(embedProvider, embedConfig) : {};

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

module.exports = { heuristics, llmJudge, ragasEval };
