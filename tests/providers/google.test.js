const { test } = require('node:test');
const assert = require('node:assert/strict');
const google = require('../../providers/google');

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

test('chat() maps a functionCall response back to a functionResponse using the id->name it minted', async () => {
  const calls = mockFetchOnce(200, { candidates: [{ content: { role: 'model', parts: [{ text: 'done' }] } }] });

  await google.chat({
    apiKey: 'k', model: 'gemini-2.5-flash',
    messages: [
      { role: 'assistant', content: '', toolCalls: [{ id: 'call-1', name: 'getWeather', args: { city: 'Jakarta' } }] },
      { role: 'tool', toolCallId: 'call-1', content: '{"temperature":30}' },
    ],
    tools: [],
  });

  const sentContents = JSON.parse(calls[0].opts.body).contents;
  assert.equal(sentContents[0].role, 'model');
  assert.equal(sentContents[0].parts[0].functionCall.name, 'getWeather');
  assert.equal(sentContents[1].role, 'user');
  assert.equal(sentContents[1].parts[0].functionResponse.name, 'getWeather'); // resolved via the id->name map, not a literal id
});

test('chat() parses functionCall parts from the response into toolCalls with generated ids', async () => {
  mockFetchOnce(200, {
    candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'getWeather', args: { city: 'Jakarta' } } }] } }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 },
  });

  const result = await google.chat({ apiKey: 'k', model: 'm', messages: [{ role: 'user', content: 'weather?' }], tools: [] });
  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0].name, 'getWeather');
  assert.deepEqual(result.toolCalls[0].args, { city: 'Jakarta' });
  assert.ok(result.toolCalls[0].id); // some non-empty generated id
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
