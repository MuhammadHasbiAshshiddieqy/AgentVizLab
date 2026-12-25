// OpenAI adapter: unified chat() + embed() interface.
// Docs: https://platform.openai.com/docs/api-reference/chat

const { fetchJson } = require('./http');

const BASE_URL = 'https://api.openai.com/v1';

function toOpenAITools(tools) {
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

function toOpenAIMessages(messages) {
  return messages.map((m) => {
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) },
        })),
      };
    }
    if (m.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: m.toolCallId,
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? null),
      };
    }
    return { role: m.role, content: m.content ?? '' };
  });
}

async function chat({ apiKey, model, messages, tools, temperature, maxTokens, signal }) {
  if (!apiKey) throw new Error('Missing OPENAI_API_KEY');
  const body = {
    model: model || 'gpt-4o-mini',
    messages: toOpenAIMessages(messages),
  };
  const openAiTools = toOpenAITools(tools);
  if (openAiTools) body.tools = openAiTools;
  if (typeof temperature === 'number' && Number.isFinite(temperature)) body.temperature = temperature;
  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0) {
    body.max_tokens = Math.floor(maxTokens);
  }

  const { res, data } = await fetchJson(
    `${BASE_URL}/chat/completions`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal,
    },
    'OpenAI'
  );
  if (!res.ok) throw new Error(data?.error?.message || `OpenAI error ${res.status}`);

  const choice = data?.choices?.[0];
  if (!choice?.message) {
    throw new Error('OpenAI returned an unexpected response without choices[0].message');
  }
  const msg = choice.message;
  const toolCalls = (msg.tool_calls || []).map((tc) => ({
    id: tc.id,
    name: tc.function?.name || '',
    args: safeParse(tc.function?.arguments),
  }));

  return {
    content: msg.content || '',
    toolCalls,
    usage: {
      promptTokens: data.usage?.prompt_tokens ?? null,
      completionTokens: data.usage?.completion_tokens ?? null,
      totalTokens: data.usage?.total_tokens ?? null,
    },
    raw: data,
  };
}

async function embed({ apiKey, model, texts, signal }) {
  if (!apiKey) throw new Error('Missing OPENAI_API_KEY');
  const { res, data } = await fetchJson(
    `${BASE_URL}/embeddings`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model: model || 'text-embedding-3-small', input: texts }),
      signal,
    },
    'OpenAI embeddings'
  );
  if (!res.ok) throw new Error(data?.error?.message || `OpenAI embeddings error ${res.status}`);
  if (!Array.isArray(data?.data)) {
    throw new Error('OpenAI embeddings returned an unexpected response without data[]');
  }
  return data.data.map((d) => d.embedding);
}

function safeParse(s) {
  if (typeof s !== 'string') return s && typeof s === 'object' ? s : {};
  try {
    const parsed = JSON.parse(s);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

module.exports = { chat, embed };
