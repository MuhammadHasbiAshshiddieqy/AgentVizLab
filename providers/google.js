// Google (Gemini models) adapter: unified chat() + embed() interface.
// Docs: https://ai.google.dev/api/generate-content, https://ai.google.dev/api/embeddings

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

function toGeminiTools(tools) {
  if (!tools || !tools.length) return undefined;
  return [
    {
      functionDeclarations: tools.map((t) => ({
        name: t.name,
        description: t.description || '',
        parameters: t.parameters || { type: 'object', properties: {} },
      })),
    },
  ];
}

// Gemini has no tool_call_id concept -- functionResponse only carries a name.
// We track id->name as we walk the history so a later 'tool' message can look
// its name back up (ids are ones we minted ourselves when parsing the model's
// functionCall parts, see chat() below).
function toGeminiContents(messages, idToName) {
  const systemParts = messages.filter((m) => m.role === 'system').map((m) => m.content);
  const contents = messages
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
                response: { content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) },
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
  return { system: systemParts.join('\n\n') || undefined, contents };
}

async function chat({ apiKey, model, messages, tools }) {
  if (!apiKey) throw new Error('Missing GOOGLE_API_KEY');
  const idToName = {};
  const { system, contents } = toGeminiContents(messages, idToName);

  const res = await fetch(`${BASE_URL}/models/${model || 'gemini-2.5-flash'}:generateContent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      contents,
      system_instruction: system ? { parts: [{ text: system }] } : undefined,
      tools: toGeminiTools(tools),
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Gemini error ${res.status}`);

  const parts = data.candidates?.[0]?.content?.parts || [];
  const textParts = parts.filter((p) => p.text).map((p) => p.text);
  const toolCalls = parts
    .filter((p) => p.functionCall)
    .map((p, i) => ({ id: `gemini-tc-${Date.now()}-${i}`, name: p.functionCall.name, args: p.functionCall.args || {} }));

  return {
    content: textParts.join('\n'),
    toolCalls,
    usage: {
      promptTokens: data.usageMetadata?.promptTokenCount ?? null,
      completionTokens: data.usageMetadata?.candidatesTokenCount ?? null,
      totalTokens: data.usageMetadata?.totalTokenCount ?? null,
    },
    raw: data,
  };
}

async function embed({ apiKey, model, texts }) {
  if (!apiKey) throw new Error('Missing GOOGLE_API_KEY');
  const embedModel = model || 'gemini-embedding-001';
  const res = await fetch(`${BASE_URL}/models/${embedModel}:batchEmbedContents`, {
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
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Gemini embeddings error ${res.status}`);
  return data.embeddings.map((e) => e.values);
}

module.exports = { chat, embed };
