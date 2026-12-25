// Ollama adapter: unified chat() + embed() interface against a local
// (or remote) Ollama server. Docs: https://github.com/ollama/ollama/blob/main/docs/api.md

const { trimSlash, makeToolCallId, createTimeoutSignal, fetchJson } = require('./http');

function toOllamaTools(tools) {
  if (!tools || !tools.length) return undefined;
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description || '',
      parameters: t.parameters || { type: 'object', properties: {} },
    },
  }));
}

function toOllamaMessages(messages) {
  const idToName = {};
  return messages.map((m) => {
    if (m.role === 'tool') {
      const msg = {
        role: 'tool',
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? null),
      };
      if (m.toolCallId && idToName[m.toolCallId]) {
        msg.tool_name = idToName[m.toolCallId];
      }
      return msg;
    }
    if (m.role === 'assistant' && m.toolCalls?.length) {
      for (const tc of m.toolCalls) {
        if (tc.id && tc.name) idToName[tc.id] = tc.name;
      }
      return {
        role: 'assistant',
        content: m.content || '',
        tool_calls: m.toolCalls.map((tc) => ({ function: { name: tc.name, arguments: tc.args || {} } })),
      };
    }
    return { role: m.role, content: m.content ?? '' };
  });
}

async function chat({ baseUrl, model, messages, tools, temperature, maxTokens, signal }) {
  const root = trimSlash(baseUrl || 'http://localhost:11434');
  const url = `${root}/api/chat`;
  const body = {
    model: model || 'llama3.2',
    messages: toOllamaMessages(messages),
    stream: false,
  };
  const ollamaTools = toOllamaTools(tools);
  if (ollamaTools) body.tools = ollamaTools;

  const options = {};
  if (typeof temperature === 'number' && Number.isFinite(temperature)) options.temperature = temperature;
  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0) {
    options.num_predict = Math.floor(maxTokens);
  }
  if (Object.keys(options).length) body.options = options;

  let res;
  let data;
  try {
    ({ res, data } = await fetchJson(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      },
      'Ollama'
    ));
  } catch (err) {
    if (/non-JSON response/.test(err.message) || err.name === 'AbortError') throw err;
    throw new Error(`Could not reach Ollama at ${url}. Is "ollama serve" running? (${err.message})`);
  }
  if (!res.ok) throw new Error(data?.error || `Ollama error ${res.status}`);

  const toolCalls = (data?.message?.tool_calls || []).map((tc, i) => ({
    id: makeToolCallId('ollama-tc', i),
    name: tc.function?.name || '',
    args: typeof tc.function?.arguments === 'string' ? safeParse(tc.function.arguments) : (tc.function?.arguments || {}),
  }));

  const promptTokens = data.prompt_eval_count ?? null;
  const completionTokens = data.eval_count ?? null;

  return {
    content: data.message?.content || '',
    toolCalls,
    usage: {
      promptTokens,
      completionTokens,
      totalTokens:
        promptTokens == null && completionTokens == null
          ? null
          : (promptTokens ?? 0) + (completionTokens ?? 0),
    },
    raw: data,
  };
}

async function embed({ baseUrl, model, texts, signal }) {
  const root = trimSlash(baseUrl || 'http://localhost:11434');
  const url = `${root}/api/embed`;
  let res;
  let data;
  try {
    ({ res, data } = await fetchJson(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: model || 'nomic-embed-text', input: texts }),
        signal,
      },
      'Ollama embeddings'
    ));
  } catch (err) {
    if (/non-JSON response/.test(err.message) || err.name === 'AbortError') throw err;
    throw new Error(`Could not reach Ollama at ${url}. Is "ollama serve" running? (${err.message})`);
  }
  if (!res.ok) throw new Error(data?.error || `Ollama embeddings error ${res.status}`);
  if (!Array.isArray(data?.embeddings)) {
    throw new Error('Ollama embeddings returned an unexpected response without embeddings[]');
  }
  return data.embeddings;
}

async function listModels(baseUrl) {
  const root = trimSlash(baseUrl || 'http://localhost:11434');
  const url = `${root}/api/tags`;
  try {
    const { res, data } = await fetchJson(
      url,
      { method: 'GET', signal: createTimeoutSignal(3000) },
      'Ollama tags'
    );
    if (!res.ok) return { ok: false, models: [], error: data?.error || `HTTP ${res.status}` };
    const models = (Array.isArray(data?.models) ? data.models : []).map((m) => ({
      name: m.name,
      size: m.size ?? null,
      family: m.details?.family || null,
      parameterSize: m.details?.parameter_size || null,
      quantization: m.details?.quantization_level || null,
    }));
    return { ok: true, models };
  } catch (err) {
    return { ok: false, models: [], error: err.message };
  }
}

function safeParse(s) {
  try {
    const parsed = JSON.parse(s);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

module.exports = { chat, embed, listModels };
