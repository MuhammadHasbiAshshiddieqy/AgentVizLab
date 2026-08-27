const { test } = require('node:test');
const assert = require('node:assert/strict');
const ollama = require('../../providers/ollama');

function mockFetchOnce(status, body) {
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(JSON.stringify(body), { status });
  };
  return calls;
}

test('chat() posts to {baseUrl}/api/chat and parses message content + tool_calls', async () => {
  const calls = mockFetchOnce(200, {
    message: { content: 'sunny', tool_calls: [{ function: { name: 'getWeather', arguments: { city: 'Jakarta' } } }] },
    prompt_eval_count: 3, eval_count: 4,
  });

  const result = await ollama.chat({
    baseUrl: 'http://localhost:11434', model: 'gemma4:e2b-mlx',
    messages: [{ role: 'user', content: 'weather?' }], tools: [],
  });

  assert.equal(calls[0].url, 'http://localhost:11434/api/chat');
  assert.equal(result.content, 'sunny');
  assert.equal(result.toolCalls[0].name, 'getWeather');
  assert.deepEqual(result.toolCalls[0].args, { city: 'Jakarta' });
  assert.equal(result.usage.totalTokens, 7);
});

test('chat() surfaces a helpful error when the connection itself fails (Ollama not running)', async () => {
  global.fetch = async () => { throw new Error('ECONNREFUSED'); };
  await assert.rejects(
    () => ollama.chat({ baseUrl: 'http://localhost:11434', model: 'm', messages: [], tools: [] }),
    /Is "ollama serve" running/
  );
});

test('embed() posts to {baseUrl}/api/embed and returns embeddings', async () => {
  mockFetchOnce(200, { embeddings: [[0.1, 0.2]] });
  const vectors = await ollama.embed({ baseUrl: 'http://localhost:11434', model: 'nomic-embed-text', texts: ['hi'] });
  assert.deepEqual(vectors, [[0.1, 0.2]]);
});
