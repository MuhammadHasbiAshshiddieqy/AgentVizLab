const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chunkText, fuse } = require('../lib/ragStorePg');

test('chunkText fixed can cut mid-word at the chunk boundary', () => {
  const text = 'abcdefghij';
  const chunks = chunkText(text, { chunkSize: 4, overlap: 1, strategy: 'fixed' });
  assert.deepEqual(chunks, ['abcd', 'defg', 'ghij']);
});

test('chunkText recursive splits on paragraph breaks instead of mid-word', () => {
  const text = 'First paragraph is here.\n\nSecond paragraph is here.';
  const chunks = chunkText(text, { chunkSize: 30, overlap: 0, strategy: 'recursive' });
  assert.deepEqual(chunks, ['First paragraph is here.', 'Second paragraph is here.']);
});

test('chunkText recursive falls back to a hard split when no natural boundary exists', () => {
  const text = 'x'.repeat(50); // no paragraph/newline/sentence boundary anywhere
  const chunks = chunkText(text, { chunkSize: 20, overlap: 0, strategy: 'recursive' });
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join('').length, 50);
});

test('fuse: a document in both semantic and lexical results outranks one in only one list', () => {
  const semantic = [{ id: 1, text: 'a' }, { id: 2, text: 'b' }];
  const lexical = [{ id: 2, text: 'b' }, { id: 3, text: 'c' }];
  const fused = fuse(semantic, lexical, 3);
  assert.equal(fused[0].id, 2); // appears in both -> highest combined RRF score
  assert.equal(fused.length, 3);
});

test('fuse respects topK and keeps highest-scored documents first', () => {
  const semantic = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const lexical = [];
  const fused = fuse(semantic, lexical, 2);
  assert.equal(fused.length, 2);
  assert.deepEqual(fused.map((d) => d.id), [1, 2]); // rank order preserved
});
