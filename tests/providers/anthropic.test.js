const { test } = require('node:test');
const assert = require('node:assert/strict');
const anthropic = require('../../providers/anthropic');

function mockFetchOnce(status, body) {
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(JSON.stringify(body), { status });
  };
  return calls;
}

test('chat() pulls system messages out into the top-level system field', async () => {
  const calls = mockFetchOnce(200, { content: [{ type: 'text', text: 'ok' }], usage: {} });

  await anthropic.chat({
    apiKey: 'k', model: 'claude-sonnet-4-5',
    messages: [{ role: 'system', content: 'be nice' }, { role: 'user', content: 'hi' }],
    tools: [],
  });

  const sentBody = JSON.parse(calls[0].opts.body);
  assert.equal(sentBody.system, 'be nice');
  assert.deepEqual(sentBody.messages, [{ role: 'user', content: 'hi' }]);
  assert.equal(calls[0].opts.headers['x-api-key'], 'k');
});

test('chat() merges consecutive tool-result messages into one user turn (Anthropic requires strict alternation)', async () => {
  const calls = mockFetchOnce(200, { content: [{ type: 'text', text: 'ok' }], usage: {} });

  await anthropic.chat({
    apiKey: 'k', model: 'claude-sonnet-4-5',
    messages: [
      { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'a', args: {} }, { id: 't2', name: 'b', args: {} }] },
      { role: 'tool', toolCallId: 't1', content: 'result A' },
      { role: 'tool', toolCallId: 't2', content: 'result B' },
    ],
    tools: [],
  });

  const sentMessages = JSON.parse(calls[0].opts.body).messages;
  assert.equal(sentMessages.length, 2); // assistant turn, then ONE merged user turn (not two)
  assert.equal(sentMessages[1].role, 'user');
  assert.equal(sentMessages[1].content.length, 2);
  assert.equal(sentMessages[1].content[0].tool_use_id, 't1');
  assert.equal(sentMessages[1].content[1].tool_use_id, 't2');
});

test('chat() parses tool_use blocks into toolCalls', async () => {
  mockFetchOnce(200, {
    content: [{ type: 'text', text: 'let me check' }, { type: 'tool_use', id: 'x1', name: 'getWeather', input: { city: 'Jakarta' } }],
    usage: { input_tokens: 3, output_tokens: 4 },
  });

  const result = await anthropic.chat({ apiKey: 'k', model: 'm', messages: [{ role: 'user', content: 'weather?' }], tools: [] });
  assert.equal(result.content, 'let me check');
  assert.deepEqual(result.toolCalls, [{ id: 'x1', name: 'getWeather', args: { city: 'Jakarta' } }]);
  assert.equal(result.usage.totalTokens, 7);
});

test('chat() throws when apiKey is missing', async () => {
  await assert.rejects(
    () => anthropic.chat({ apiKey: '', model: 'm', messages: [], tools: [] }),
    /Missing ANTHROPIC_API_KEY/
  );
});

test('embed() always throws -- Anthropic has no embeddings endpoint', async () => {
  await assert.rejects(() => anthropic.embed(), /no embeddings API/);
});
