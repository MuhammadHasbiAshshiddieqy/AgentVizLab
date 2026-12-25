// Google (Gemini models) adapter: unified chat() + embed() interface.
// Docs: https://ai.google.dev/api/generate-content, https://ai.google.dev/api/embeddings

const { fetchJson, makeToolCallId } = require('./http');

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

function toGeminiTools(tools) {
  if (!tools || !tools.length) return undefined;
  return [
    {
      functionDeclarations: tools.map((t) => {
        const decl = {
          name: t.name,
          description: t.description || '',
        };
        const props = t.parameters?.properties;
        // Gemini rejects function declarations with empty OBJECT `properties: {}`.
        if (props && typeof props === 'object' && Object.keys(props).length > 0) {
          decl.parameters = t.parameters;
        }
        return decl;
      }),
    },
  ];
}

// Gemini has no tool_call_id concept -- functionResponse only carries a name.
// We track id->name as we walk the history so a later 'tool' message can look
// its name back up (ids are ones we minted ourselves when parsing the model's
// functionCall parts, see chat() below).
function toGeminiContents(messages, idToName) {
  const systemParts = messages
    .filter((m) => m.role === 'system' && typeof m.content === 'string' && m.content.trim())
    .map((m) => m.content);

  const mapped = messages
    .filter((m) => m.role !== 'system')
    .map((m) => {
      if (m.role === 'tool') {
        const name = idToName[m.toolCallId] || 'unknown_function';
        return {
          role: 'user',
          parts: [
            {
              functionResponse: {
                name,
                response: { content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? null) },
              },
            },
          ],
        };
      }
      if (m.role === 'assistant' && m.toolCalls?.length) {
        const parts = [];
        if (m.content) parts.push({ text: m.content });
        for (const tc of m.toolCalls) {
          idToName[tc.id] = tc.name;
          parts.push({ functionCall: { name: tc.name, args: tc.args || {} } });
        }
        return { role: 'model', parts };
      }
      return { role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content || '' }] };
    });

  // Gemini rejects consecutive same-role turns (e.g. parallel functionResponse
  // messages after multiple tool calls). Merge them into one turn.
  const contents = [];
  for (const turn of mapped) {
    const prev = contents[contents.length - 1];
    if (prev && prev.role === turn.role) {
      prev.parts = [...prev.parts, ...turn.parts];
    } else {
      contents.push({ role: turn.role, parts: [...turn.parts] });
    }
  }

  return { system: systemParts.join('\n\n') || undefined, contents };
}

async function chat({ apiKey, model, messages, tools, temperature, maxTokens, signal }) {
  if (!apiKey) throw new Error('Missing GOOGLE_API_KEY');
  const idToName = {};
  const { system, contents } = toGeminiContents(messages, idToName);

  const body = { contents };
  if (system) body.system_instruction = { parts: [{ text: system }] };
  const geminiTools = toGeminiTools(tools);
  if (geminiTools) body.tools = geminiTools;

  const generationConfig = {};
  if (typeof temperature === 'number' && Number.isFinite(temperature)) generationConfig.temperature = temperature;
  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0) {
    generationConfig.maxOutputTokens = Math.floor(maxTokens);
  }
  if (Object.keys(generationConfig).length) body.generationConfig = generationConfig;

  const { res, data } = await fetchJson(
    `${BASE_URL}/models/${encodeURIComponent(model || 'gemini-2.5-flash')}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal,
    },
    'Gemini'
  );
  if (!res.ok) throw new Error(data?.error?.message || `Gemini error ${res.status}`);

  const parts = data?.candidates?.[0]?.content?.parts || [];
  const textParts = parts.filter((p) => p.text && !p.thought).map((p) => p.text);
  const thoughtParts = parts.filter((p) => p.text && p.thought).map((p) => p.text);
  const toolCalls = parts
    .filter((p) => p.functionCall)
    .map((p, i) => ({
      id: makeToolCallId('gemini-tc', i),
      name: p.functionCall.name,
      args: p.functionCall.args || {},
    }));

  const out = {
    content: textParts.join('\n'),
    toolCalls,
    usage: {
      promptTokens: data.usageMetadata?.promptTokenCount ?? null,
      completionTokens: data.usageMetadata?.candidatesTokenCount ?? null,
      totalTokens: data.usageMetadata?.totalTokenCount ?? null,
    },
    raw: data,
  };
  if (thoughtParts.length) out.reasoning = thoughtParts.join('\n');
  return out;
}

async function embed({ apiKey, model, texts, signal }) {
  if (!apiKey) throw new Error('Missing GOOGLE_API_KEY');
  const embedModel = model || 'gemini-embedding-001';
  const { res, data } = await fetchJson(
    `${BASE_URL}/models/${encodeURIComponent(embedModel)}:batchEmbedContents`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        requests: texts.map((text) => ({
          model: `models/${embedModel}`,
          content: { parts: [{ text }] },
        })),
      }),
      signal,
    },
    'Gemini embeddings'
  );
  if (!res.ok) throw new Error(data?.error?.message || `Gemini embeddings error ${res.status}`);
  if (!Array.isArray(data?.embeddings)) {
    throw new Error('Gemini embeddings returned an unexpected response without embeddings[]');
  }
  return data.embeddings.map((e) => e.values);
}

module.exports = { chat, embed };
