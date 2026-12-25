const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { addCustomTool, updateCustomTool, removeCustomTool, executeTool, testTool } = require('../lib/tools');

const ADDED = ['addTwo', 'leaky', 'fetchTyped', 'spins', 'escapeTry', 'namedFn', 'destructureFn', 'conciseArrow', 'editableTool'];
after(() => {
  for (const name of ADDED) removeCustomTool(name);
});

test('a well-behaved custom tool executes and returns its result', async () => {
  addCustomTool({ name: 'addTwo', description: '', parameters: {}, code: 'return args.a + args.b;' });
  const result = await executeTool('addTwo', { a: 2, b: 3 });
  assert.equal(result, 5);
});

test('custom tool code cannot reach process, require, global, or host Function via args prototype', async () => {
  addCustomTool({
    name: 'leaky',
    description: '',
    parameters: {},
    code: 'return { p: typeof process, r: typeof require, g: typeof global, b: typeof Buffer };',
  });
  const result = await executeTool('leaky', {});
  assert.deepEqual(result, { p: 'undefined', r: 'undefined', g: 'undefined', b: 'undefined' });

  addCustomTool({
    name: 'escapeTry',
    description: '',
    parameters: {},
    code: 'const Fn = args.constructor.constructor; return Fn("return typeof process")();',
  });
  await assert.rejects(() => executeTool('escapeTry', {}), /code generation from strings disallowed/i);
});

test('supports named function, destructured arrow, and concise arrow signatures', async () => {
  addCustomTool({ name: 'namedFn', description: '', parameters: {}, code: 'function sum(input) { return input.x + input.y; }' });
  assert.equal(await executeTool('namedFn', { x: 4, y: 6 }), 10);

  addCustomTool({ name: 'destructureFn', description: '', parameters: {}, code: '({ city }) => ({ upper: city.toUpperCase() })' });
  assert.deepEqual(await executeTool('destructureFn', { city: 'jakarta' }), { upper: 'JAKARTA' });

  addCustomTool({ name: 'conciseArrow', description: '', parameters: {}, code: 'p => p.n * 3' });
  assert.equal(await executeTool('conciseArrow', { n: 7 }), 21);
});

test('rejects invalid JS syntax immediately on addCustomTool', () => {
  assert.throws(
    () => addCustomTool({ name: 'badSyntax', description: '', parameters: {}, code: 'return {{{' }),
    /SyntaxError|Unexpected|Tool/i
  );
});

test('custom tool code can still use fetch', async () => {
  addCustomTool({ name: 'fetchTyped', description: '', parameters: {}, code: 'return typeof fetch;' });
  assert.equal(await executeTool('fetchTyped', {}), 'function');
});

test('a runaway custom tool is killed by the timeout instead of hanging forever', async () => {
  addCustomTool({ name: 'spins', description: '', parameters: {}, code: 'while (true) {}' });
  await assert.rejects(() => executeTool('spins', {}), /timed out/i);
});

test('updateCustomTool and testTool work cleanly', async () => {
  addCustomTool({ name: 'editableTool', description: 'v1', parameters: {}, code: 'return args.n + 1;' });
  updateCustomTool('editableTool', { description: 'v2', code: 'return args.n + 10;' });
  assert.equal(await executeTool('editableTool', { n: 5 }), 15);

  const dry = await testTool({ code: '({ a }) => a * a', args: { a: 6 } });
  assert.equal(dry.ok, true);
  assert.equal(dry.result, 36);
});

test('rejects colliding with or deleting a default tool', () => {
  assert.throws(
    () => addCustomTool({ name: 'getWeather', description: '', parameters: {}, code: 'return 1;' }),
    /default tool name/
  );
  assert.throws(() => removeCustomTool('getWeather'), /cannot be removed/);
});
