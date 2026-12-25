const { test } = require('node:test');
const assert = require('node:assert/strict');
const U = require('../public/utils');

test('parseInline preserves snake_case identifiers and blocks javascript: URLs', () => {
  const toks = U.parseInline('Query `rag_chunks` with ts_rank_cd and [bad](javascript:alert(1)) and [ok](https://example.com)');
  assert.equal(toks.some((t) => t.type === 'em'), false);
  assert.equal(toks.some((t) => t.type === 'code' && t.value === 'rag_chunks'), true);
  assert.equal(toks.some((t) => t.type === 'link' && t.href === 'https://example.com'), true);
  assert.equal(toks.some((t) => t.type === 'link' && /javascript/.test(t.href)), false);
});

test('parseMarkdown handles fenced code blocks, headings, tables, blockquotes, and lists', () => {
  const md = [
    '# Title',
    '',
    '> Quote line',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '```js',
    'const x = 1;',
    '```',
    '',
    '- item one',
    '- item two',
  ].join('\n');
  const blocks = U.parseMarkdown(md);
  assert.deepEqual(blocks.map((b) => b.type), ['heading', 'blockquote', 'table', 'code', 'ul']);
  assert.equal(blocks[3].lang, 'js');
  assert.equal(blocks[3].code, 'const x = 1;');
});

test('chunkPreviewFromText clamps overlap safely without hanging', () => {
  const out = U.chunkPreviewFromText('hello world testing', 5, 99, 5);
  assert.ok(out.length > 0 && out.length <= 5);
});

test('timelineToSequence avoids blaming Tools lane when a tool call is rejected', () => {
  const seq = U.timelineToSequence([
    { type: 'user_input', content: 'hi' },
    { type: 'llm_prompt', round: 1 },
    { type: 'llm_response', round: 1, toolCalls: [{ id: '1', name: 'getWeather' }], durationMs: 120 },
    { type: 'tool_call_pending', round: 1, approvalId: 'a1', name: 'getWeather' },
    { type: 'tool_call_decided', round: 1, approvalId: 'a1', approved: false },
    { type: 'tool_result', round: 1, approvalId: 'a1', name: 'getWeather', rejected: true },
    { type: 'eval_start' },
    { type: 'eval_result', durationMs: 40 },
    { type: 'turn_complete' },
  ]);
  assert.equal(seq.participants.includes('Tools'), false);
  assert.equal(seq.participants.includes('Evaluator'), true);
  assert.ok(seq.events.some((e) => e.from === 'Server' && e.to === 'Server' && /rejected/.test(e.label)));
});

test('computeRoundStatus, computeOverallRagas, and estimateCost behave accurately', () => {
  assert.equal(
    U.computeRoundStatus([{ type: 'tool_call_pending', approvalId: 'a1' }], false, null),
    'waiting_approval'
  );
  assert.equal(
    U.computeRoundStatus([{ type: 'tool_call_pending', approvalId: 'a1' }, { type: 'tool_call_decided', approvalId: 'a1', approved: true }, { type: 'llm_response' }], false, null),
    'completed'
  );
  const overall = U.computeOverallRagas({ faithfulness: 0.8, answerRelevancy: 1.0, contextPrecision: 0.6, contextRecall: null });
  assert.ok(Math.abs(overall - 0.8) < 1e-9);
  assert.equal(U.estimateCost('ollama', 'gemma4:e2b-mlx', 500, 100), 0);
  assert.ok(U.estimateCost('openai', 'gpt-4o-mini', 1000000, 0) > 0.14);
});
