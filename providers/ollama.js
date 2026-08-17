// Ollama adapter: unified chat() + embed() interface against a local
// (or remote) Ollama server. Docs: https://github.com/ollama/ollama/blob/main/docs/api.md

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
  return messages.map((m) => {
    if (m.role === 'tool') {
      return { role: 'tool', content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) };
    }
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        content: m.content || '',
        tool_calls: m.toolCalls.map((tc) => ({ function: { name: tc.name, arguments: tc.args || {} } })),
      };
    }
    return { role: m.role, content: m.content };
  });
}

async function chat({ baseUrl, model, messages, tools }) {
  const url = `${baseUrl || 'http://localhost:11434'}/api/chat`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: model || 'llama3.2',
        messages: toOllamaMessages(messages),
        tools: toOllamaTools(tools),
        stream: false,
      }),
    });
  } catch (err) {
    throw new Error(`Could not reach Ollama at ${url}. Is "ollama serve" running? (${err.message})`);
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Ollama error ${res.status}`);

  const toolCalls = (data.message?.tool_calls || []).map((tc, i) => ({
    id: `ollama-tc-${i}`,
    name: tc.function.name,
    args: typeof tc.function.arguments === 'string' ? safeParse(tc.function.arguments) : tc.function.arguments,
  }));

  return {
    content: data.message?.content || '',
    toolCalls,
    usage: {
      promptTokens: data.prompt_eval_count ?? null,
      completionTokens: data.eval_count ?? null,
      totalTokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0),
    },
    raw: data,
  };
}

async function embed({ baseUrl, model, texts }) {
  const url = `${baseUrl || 'http://localhost:11434'}/api/embed`;
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: model || 'nomic-embed-text', input: texts }),
    });
  } catch (err) {
    throw new Error(`Could not reach Ollama at ${url}. Is "ollama serve" running? (${err.message})`);
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Ollama embeddings error ${res.status}`);
  return data.embeddings;
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

module.exports = { chat, embed };
