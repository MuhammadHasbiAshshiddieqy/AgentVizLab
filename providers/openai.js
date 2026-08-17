// OpenAI adapter: unified chat() + embed() interface.
// Docs: https://platform.openai.com/docs/api-reference/chat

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
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
      };
    }
    return { role: m.role, content: m.content };
  });
}

async function chat({ apiKey, model, messages, tools }) {
  if (!apiKey) throw new Error('Missing OPENAI_API_KEY');
  const body = {
    model: model || 'gpt-4o-mini',
    messages: toOpenAIMessages(messages),
    tools: toOpenAITools(tools),
  };
  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `OpenAI error ${res.status}`);

  const choice = data.choices[0];
  const msg = choice.message;
  const toolCalls = (msg.tool_calls || []).map((tc) => ({
    id: tc.id,
    name: tc.function.name,
    args: safeParse(tc.function.arguments),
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

async function embed({ apiKey, model, texts }) {
  if (!apiKey) throw new Error('Missing OPENAI_API_KEY');
  const res = await fetch(`${BASE_URL}/embeddings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ model: model || 'text-embedding-3-small', input: texts }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `OpenAI embeddings error ${res.status}`);
  return data.data.map((d) => d.embedding);
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

module.exports = { chat, embed };
