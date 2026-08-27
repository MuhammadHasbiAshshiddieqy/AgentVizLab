const { test } = require('node:test');
const assert = require('node:assert/strict');
const { addCustomTool, removeCustomTool, executeTool } = require('../lib/tools');

test.after(() => {
  removeCustomTool('addTwo');
  removeCustomTool('leaky');
  removeCustomTool('fetchTyped');
  removeCustomTool('spins');
});

test('a well-behaved custom tool executes and returns its result', async () => {
  addCustomTool({ name: 'addTwo', description: '', parameters: {}, code: 'return args.a + args.b;' });
  const result = await executeTool('addTwo', { a: 2, b: 3 });
  assert.equal(result, 5);
});

test('custom tool code cannot reach process, require, or global', async () => {
  addCustomTool({
    name: 'leaky',
    description: '',
    parameters: {},
    code: 'return { p: typeof process, r: typeof require, g: typeof global, b: typeof Buffer };',
  });
  // The vm sandbox is a different V8 context, so the returned object's
  // prototype isn't the main realm's Object.prototype -- compare fields
  // individually instead of a deep-equal (which checks prototype identity too).
  const result = await executeTool('leaky', {});
  assert.equal(result.p, 'undefined');
  assert.equal(result.r, 'undefined');
  assert.equal(result.g, 'undefined');
  assert.equal(result.b, 'undefined');
});

test('custom tool code can still use fetch', async () => {
  addCustomTool({ name: 'fetchTyped', description: '', parameters: {}, code: 'return typeof fetch;' });
  assert.equal(await executeTool('fetchTyped', {}), 'function');
});

test('a runaway custom tool is killed by the timeout instead of hanging forever', async () => {
  addCustomTool({ name: 'spins', description: '', parameters: {}, code: 'while (true) {}' });
  await assert.rejects(() => executeTool('spins', {}), /timed out/i);
});

test('rejects a tool name that collides with a default tool', () => {
  assert.throws(
    () => addCustomTool({ name: 'getWeather', description: '', parameters: {}, code: 'return 1;' }),
    /default tool name/
  );
});
