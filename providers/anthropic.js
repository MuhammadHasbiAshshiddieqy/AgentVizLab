// Anthropic adapter: unified chat() interface. No embeddings endpoint --
// embed() throws so the UI can steer users to pick a different embedding provider.
// Docs: https://docs.claude.com/en/api/messages

const BASE_URL = 'https://api.anthropic.com/v1';
const API_VERSION = '2023-06-01';

function toAnthropicTools(tools) {
  if (!tools || !tools.length) return undefined;
  return tools.map((t) => ({
    name: t.name,
    description: t.description || '',
    input_schema: t.parameters || { type: 'object', properties: {} },
  }));
}

function splitSystem(messages) {
  const systemParts = messages.filter((m) => m.role === 'system').map((m) => m.content);
  const mapped = messages
    .filter((m) => m.role !== 'system')
    .map((m) => {
      if (m.role === 'tool') {
        return {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: m.toolCallId,
              content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
            },
          ],
        };
      }
      if (m.role === 'assistant' && m.toolCalls?.length) {
        const blocks = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const tc of m.toolCalls) {
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args || {} });
        }
        return { role: 'assistant', content: blocks };
      }
      return { role: m.role, content: typeof m.content === 'string' ? m.content : m.content };
    });

  // Anthropic requires strictly alternating roles -- merge consecutive
  // same-role messages (e.g. multiple tool results in a row) into one.
  const rest = [];
  for (const m of mapped) {
    const prev = rest[rest.length - 1];
    if (prev && prev.role === m.role) {
      const prevContent = Array.isArray(prev.content) ? prev.content : [{ type: 'text', text: prev.content }];
      const nextContent = Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }];
      prev.content = [...prevContent, ...nextContent];
    } else {
      rest.push({ ...m, content: Array.isArray(m.content) ? m.content : m.content });
    }
  }
  return { system: systemParts.join('\n\n') || undefined, messages: rest };
}

async function chat({ apiKey, model, messages, tools }) {
  if (!apiKey) throw new Error('Missing ANTHROPIC_API_KEY');
  const { system, messages: anthropicMessages } = splitSystem(messages);

  const res = await fetch(`${BASE_URL}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': API_VERSION,
    },
    body: JSON.stringify({
      model: model || 'claude-sonnet-4-5-20250929',
      max_tokens: 1024,
      system,
      messages: anthropicMessages,
      tools: toAnthropicTools(tools),
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Anthropic error ${res.status}`);

  const textParts = data.content.filter((c) => c.type === 'text').map((c) => c.text);
  const toolCalls = data.content
    .filter((c) => c.type === 'tool_use')
    .map((c) => ({ id: c.id, name: c.name, args: c.input }));

  return {
    content: textParts.join('\n'),
    toolCalls,
    usage: {
      promptTokens: data.usage?.input_tokens ?? null,
      completionTokens: data.usage?.output_tokens ?? null,
      totalTokens: (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0),
    },
    raw: data,
  };
}

async function embed() {
  throw new Error('Anthropic has no embeddings API -- pick OpenAI or Ollama as the embedding provider.');
}

module.exports = { chat, embed };
