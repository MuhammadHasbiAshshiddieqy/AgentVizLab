// Anthropic adapter: unified chat() interface. No embeddings endpoint --
// embed() throws so the UI can steer users to pick a different embedding provider.
// Docs: https://docs.claude.com/en/api/messages

const { fetchJson } = require('./http');

const BASE_URL = 'https://api.anthropic.com/v1';
const API_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 4096;

function toAnthropicTools(tools) {
  if (!tools || !tools.length) return undefined;
  return tools.map((t) => ({
    name: t.name,
    description: t.description || '',
    input_schema: t.parameters || { type: 'object', properties: {} },
  }));
}

function toBlocks(content) {
  if (Array.isArray(content)) {
    return content.filter((block) => {
      if (!block) return false;
      if (block.type === 'text' && !block.text) return false;
      return true;
    });
  }
  if (typeof content === 'string') {
    return content.length > 0 ? [{ type: 'text', text: content }] : [];
  }
  if (content == null) return [];
  return [{ type: 'text', text: JSON.stringify(content) }];
}

function splitSystem(messages) {
  const systemParts = messages
    .filter((m) => m.role === 'system' && typeof m.content === 'string' && m.content.trim())
    .map((m) => m.content);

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
              content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? null),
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
      return { role: m.role, content: m.content ?? '' };
    });

  // Anthropic requires strictly alternating roles -- merge consecutive
  // same-role messages (e.g. multiple tool results in a row) into one,
  // never emitting empty `{ type: 'text', text: '' }` blocks.
  const rest = [];
  for (const m of mapped) {
    const prev = rest[rest.length - 1];
    if (prev && prev.role === m.role) {
      const merged = [...toBlocks(prev.content), ...toBlocks(m.content)];
      prev.content = merged;
    } else if (Array.isArray(m.content)) {
      const cleaned = toBlocks(m.content);
      if (cleaned.length) rest.push({ role: m.role, content: cleaned });
    } else if (typeof m.content === 'string' && m.content.length > 0) {
      rest.push({ role: m.role, content: m.content });
    }
  }
  return { system: systemParts.join('\n\n') || undefined, messages: rest };
}

async function chat({ apiKey, model, messages, tools, temperature, maxTokens, signal }) {
  if (!apiKey) throw new Error('Missing ANTHROPIC_API_KEY');
  const { system, messages: anthropicMessages } = splitSystem(messages);

  const body = {
    model: model || 'claude-sonnet-4-5-20250929',
    max_tokens:
      typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0
        ? Math.floor(maxTokens)
        : DEFAULT_MAX_TOKENS,
    messages: anthropicMessages,
  };
  if (system) body.system = system;
  const anthropicTools = toAnthropicTools(tools);
  if (anthropicTools) body.tools = anthropicTools;
  if (typeof temperature === 'number' && Number.isFinite(temperature)) body.temperature = temperature;

  const { res, data } = await fetchJson(
    `${BASE_URL}/messages`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': API_VERSION,
      },
      body: JSON.stringify(body),
      signal,
    },
    'Anthropic'
  );
  if (!res.ok) throw new Error(data?.error?.message || `Anthropic error ${res.status}`);
  if (!Array.isArray(data?.content)) {
    throw new Error('Anthropic returned an unexpected response without content[]');
  }

  const textParts = data.content.filter((c) => c.type === 'text').map((c) => c.text);
  const toolCalls = data.content
    .filter((c) => c.type === 'tool_use')
    .map((c) => ({ id: c.id, name: c.name, args: c.input || {} }));

  const promptTokens = data.usage?.input_tokens ?? null;
  const completionTokens = data.usage?.output_tokens ?? null;

  return {
    content: textParts.join('\n'),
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

async function embed() {
  throw new Error('Anthropic has no embeddings API -- pick OpenAI, Google, or Ollama as the embedding provider.');
}

module.exports = { chat, embed };
