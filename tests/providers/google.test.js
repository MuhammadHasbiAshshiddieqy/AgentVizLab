const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const google = require('../../providers/google');

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });

function mockFetchOnce(status, body) {
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(JSON.stringify(body), { status });
  };
  return calls;
}

test('chat() maps system messages to system_instruction and sends x-goog-api-key', async () => {
  const calls = mockFetchOnce(200, { candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }] });

  await google.chat({
    apiKey: 'k', model: 'gemini-2.5-flash',
    messages: [{ role: 'system', content: 'be nice' }, { role: 'user', content: 'hi' }],
    tools: [],
  });

  const sentBody = JSON.parse(calls[0].opts.body);
  assert.equal(sentBody.system_instruction.parts[0].text, 'be nice');
  assert.deepEqual(sentBody.contents, [{ role: 'user', parts: [{ text: 'hi' }] }]);
  assert.equal(calls[0].opts.headers['x-goog-api-key'], 'k');
});

test('chat() omits parameters on zero-arg tools', async () => {
  const calls = mockFetchOnce(200, { candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }] });

  await google.chat({
    apiKey: 'k', model: 'gemini-2.5-flash',
    messages: [{ role: 'user', content: 'where am i?' }],
    tools: [
      { name: 'getCurrentLocation', description: 'loc', parameters: { type: 'object', properties: {}, required: [] } },
      { name: 'getWeather', description: 'w', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } },
    ],
  });

  const decls = JSON.parse(calls[0].opts.body).tools[0].functionDeclarations;
  assert.equal('parameters' in decls[0], false);
  assert.ok(decls[1].parameters.properties.city);
});

test('chat() merges consecutive functionResponse tool messages into one user turn', async () => {
  const calls = mockFetchOnce(200, { candidates: [{ content: { role: 'model', parts: [{ text: 'done' }] } }] });

  await google.chat({
    apiKey: 'k', model: 'gemini-2.5-flash',
    messages: [
      {
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'c1', name: 'getCurrentLocation', args: {} },
          { id: 'c2', name: 'getWeather', args: { city: 'Jakarta' } },
        ],
      },
      { role: 'tool', toolCallId: 'c1', content: '{"city":"Jakarta"}' },
      { role: 'tool', toolCallId: 'c2', content: '{"temperature":30}' },
    ],
    tools: [],
  });

  const sentContents = JSON.parse(calls[0].opts.body).contents;
  assert.equal(sentContents.length, 2);
  assert.equal(sentContents[0].role, 'model');
  assert.equal(sentContents[1].role, 'user');
  assert.equal(sentContents[1].parts.length, 2);
  assert.equal(sentContents[1].parts[0].functionResponse.name, 'getCurrentLocation');
  assert.equal(sentContents[1].parts[1].functionResponse.name, 'getWeather');
});

test('chat() filters thought parts into reasoning field and keeps visible answer in content', async () => {
  mockFetchOnce(200, {
    candidates: [{
      content: {
        role: 'model',
        parts: [
          { text: 'internal reasoning', thought: true },
          { text: 'final answer', thought: false },
        ],
      },
    }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 },
  });

  const result = await google.chat({ apiKey: 'k', model: 'gemini-2.5-flash', messages: [{ role: 'user', content: 'hi' }], tools: [] });
  assert.equal(result.content, 'final answer');
  assert.equal(result.reasoning, 'internal reasoning');
});

test('chat() parses functionCall parts into toolCalls with unique generated ids', async () => {
  mockFetchOnce(200, {
    candidates: [{
      content: {
        role: 'model',
        parts: [
          { functionCall: { name: 'getWeather', args: { city: 'Jakarta' } } },
          { functionCall: { name: 'getWeather', args: { city: 'Bandung' } } },
        ],
      },
    }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 },
  });

  const result = await google.chat({ apiKey: 'k', model: 'm', messages: [{ role: 'user', content: 'weather?' }], tools: [] });
  assert.equal(result.toolCalls.length, 2);
  assert.notEqual(result.toolCalls[0].id, result.toolCalls[1].id);
  assert.equal(result.usage.totalTokens, 7);
});

test('chat() throws when apiKey is missing', async () => {
  await assert.rejects(() => google.chat({ apiKey: '', model: 'm', messages: [], tools: [] }), /Missing GOOGLE_API_KEY/);
});

test('embed() posts to batchEmbedContents and returns embedding values', async () => {
  mockFetchOnce(200, { embeddings: [{ values: [0.1, 0.2] }, { values: [0.3, 0.4] }] });
  const vectors = await google.embed({ apiKey: 'k', model: 'gemini-embedding-001', texts: ['a', 'b'] });
  assert.deepEqual(vectors, [[0.1, 0.2], [0.3, 0.4]]);
});
