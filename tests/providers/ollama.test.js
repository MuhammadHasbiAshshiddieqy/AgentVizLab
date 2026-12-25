const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const ollama = require('../../providers/ollama');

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

test('chat() strips trailing slash, attaches tool_name, and parses tool_calls with unique ids', async () => {
  const calls = mockFetchOnce(200, {
    message: {
      content: 'sunny',
      tool_calls: [
        { function: { name: 'getWeather', arguments: { city: 'Jakarta' } } },
        { function: { name: 'getWeather', arguments: '{"city":"Bandung"}' } },
      ],
    },
    prompt_eval_count: 3, eval_count: 4,
  });

  const result = await ollama.chat({
    baseUrl: 'http://localhost:11434///',
    model: 'gemma4:e2b-mlx',
    messages: [
      { role: 'assistant', content: '', toolCalls: [{ id: 'tc-1', name: 'getWeather', args: { city: 'Jakarta' } }] },
      { role: 'tool', toolCallId: 'tc-1', content: '{"temperature":30}' },
    ],
    tools: [],
    temperature: 0.4,
    maxTokens: 128,
  });

  assert.equal(calls[0].url, 'http://localhost:11434/api/chat');
  const sent = JSON.parse(calls[0].opts.body);
  assert.equal(sent.messages[1].tool_name, 'getWeather');
  assert.deepEqual(sent.options, { temperature: 0.4, num_predict: 128 });
  assert.equal(result.content, 'sunny');
  assert.equal(result.toolCalls.length, 2);
  assert.notEqual(result.toolCalls[0].id, result.toolCalls[1].id);
  assert.deepEqual(result.toolCalls[1].args, { city: 'Bandung' });
  assert.equal(result.usage.totalTokens, 7);
});

test('chat() surfaces a helpful error when Ollama is unreachable', async () => {
  global.fetch = async () => { throw new Error('ECONNREFUSED'); };
  await assert.rejects(
    () => ollama.chat({ baseUrl: 'http://localhost:11434', model: 'm', messages: [], tools: [] }),
    /Is "ollama serve" running/
  );
});

test('embed() posts to {baseUrl}/api/embed and returns embeddings', async () => {
  mockFetchOnce(200, { embeddings: [[0.1, 0.2]] });
  const vectors = await ollama.embed({ baseUrl: 'http://localhost:11434/', model: 'nomic-embed-text', texts: ['hi'] });
  assert.deepEqual(vectors, [[0.1, 0.2]]);
});

test('listModels() returns installed model summaries from /api/tags', async () => {
  mockFetchOnce(200, {
    models: [
      { name: 'gemma4:e2b-mlx', size: 1234, details: { family: 'gemma', parameter_size: '2B' } },
    ],
  });
  const res = await ollama.listModels('http://localhost:11434/');
  assert.equal(res.ok, true);
  assert.equal(res.models.length, 1);
  assert.equal(res.models[0].name, 'gemma4:e2b-mlx');
  assert.equal(res.models[0].family, 'gemma');
});
