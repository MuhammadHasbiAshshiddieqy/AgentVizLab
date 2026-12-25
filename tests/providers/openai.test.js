const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const openai = require('../../providers/openai');

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });

function mockFetchOnce(status, body, isRaw = false) {
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(isRaw ? body : JSON.stringify(body), { status });
  };
  return calls;
}

test('chat() sends messages/tools/options in OpenAI shape and parses a plain text reply', async () => {
  const calls = mockFetchOnce(200, {
    choices: [{ message: { content: 'hi there', tool_calls: null } }],
    usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
  });

  const result = await openai.chat({
    apiKey: 'k', model: 'gpt-4o-mini',
    messages: [{ role: 'user', content: 'hello' }],
    tools: [{ name: 'getWeather', description: 'd', parameters: { type: 'object', properties: {} } }],
    temperature: 0.3,
    maxTokens: 256,
  });

  const sentBody = JSON.parse(calls[0].opts.body);
  assert.deepEqual(sentBody.messages, [{ role: 'user', content: 'hello' }]);
  assert.equal(sentBody.tools[0].type, 'function');
  assert.equal(sentBody.tools[0].function.name, 'getWeather');
  assert.equal(sentBody.temperature, 0.3);
  assert.equal(sentBody.max_tokens, 256);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer k');

  assert.equal(result.content, 'hi there');
  assert.deepEqual(result.toolCalls, []);
  assert.equal(result.usage.totalTokens, 7);
});

test('chat() maps an assistant tool_calls response, then a tool-result message back to OpenAI shape', async () => {
  const calls = mockFetchOnce(200, {
    choices: [{ message: { content: null, tool_calls: [{ id: 'call_1', function: { name: 'getWeather', arguments: '{"city":"Jakarta"}' } }] } }],
    usage: {},
  });

  const result = await openai.chat({
    apiKey: 'k', model: 'gpt-4o-mini',
    messages: [
      { role: 'assistant', content: null, toolCalls: [{ id: 'call_1', name: 'getWeather', args: { city: 'Jakarta' } }] },
      { role: 'tool', toolCallId: 'call_1', content: '{"temperature":30}' },
    ],
    tools: [],
  });

  const sentMessages = JSON.parse(calls[0].opts.body).messages;
  assert.equal(sentMessages[0].tool_calls[0].function.name, 'getWeather');
  assert.equal(sentMessages[1].role, 'tool');
  assert.equal(sentMessages[1].tool_call_id, 'call_1');

  assert.deepEqual(result.toolCalls, [{ id: 'call_1', name: 'getWeather', args: { city: 'Jakarta' } }]);
});

test('chat() throws when apiKey is missing', async () => {
  await assert.rejects(
    () => openai.chat({ apiKey: '', model: 'gpt-4o-mini', messages: [], tools: [] }),
    /Missing OPENAI_API_KEY/
  );
});

test('chat() surfaces the API error message on a non-ok response', async () => {
  mockFetchOnce(401, { error: { message: 'invalid api key' } });
  await assert.rejects(
    () => openai.chat({ apiKey: 'bad', model: 'gpt-4o-mini', messages: [], tools: [] }),
    /invalid api key/
  );
});

test('chat() surfaces non-JSON gateway errors cleanly instead of SyntaxError', async () => {
  mockFetchOnce(502, '<html>Bad Gateway</html>', true);
  await assert.rejects(
    () => openai.chat({ apiKey: 'k', model: 'gpt-4o-mini', messages: [], tools: [] }),
    /non-JSON response \(HTTP 502\)/
  );
});

test('chat() guards against missing choices array', async () => {
  mockFetchOnce(200, { choices: [] });
  await assert.rejects(
    () => openai.chat({ apiKey: 'k', model: 'gpt-4o-mini', messages: [], tools: [] }),
    /without choices\[0\]\.message/
  );
});

test('embed() posts texts and returns the embedding vectors', async () => {
  mockFetchOnce(200, { data: [{ embedding: [0.1, 0.2] }, { embedding: [0.3, 0.4] }] });
  const vectors = await openai.embed({ apiKey: 'k', model: 'text-embedding-3-small', texts: ['a', 'b'] });
  assert.deepEqual(vectors, [[0.1, 0.2], [0.3, 0.4]]);
});
