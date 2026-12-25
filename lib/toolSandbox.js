// Runs custom-tool code inside an isolated V8 context (node:vm) instead of
// Node's global scope. Unlike `new Function()`, a vm context has no `process`,
// `require`, `Buffer`, `global`, or `module` unless explicitly added -- only
// what's listed in `sandbox` below is reachable from tool code.
//
// Args are serialized into JSON and parsed INSIDE the VM realm so
// `args.constructor.constructor` resolves to the VM realm's Function (blocked
// by `codeGeneration: { strings: false, wasm: false }`) rather than the host
// realm's Function.
//
// This is context isolation + a timeout, NOT a hardened security boundary --
// Node's own docs don't guarantee `vm` is safe against determined attackers.
// For untrusted multi-tenant code, use a separate process or `isolated-vm`.

const vm = require('node:vm');

function createFetchSignal(timeoutMs) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs);
  }
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(new Error(`fetch timed out after ${timeoutMs}ms`)), timeoutMs);
  t.unref?.();
  return ac.signal;
}

function normalizeValue(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return value;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

function buildWrappedSource(code, { isExpression = false, serializedArgsLiteral = '"{}"' } = {}) {
  if (isExpression) {
    return `(async () => { "use strict"; const args = JSON.parse(${serializedArgsLiteral}); return await (\n${code}\n)(args); })()`;
  }
  return `(async () => { "use strict"; const args = JSON.parse(${serializedArgsLiteral});\n${code}\n})()`;
}

function validateToolCode(code, isExpression = false) {
  const source = buildWrappedSource(code, { isExpression });
  new vm.Script(source, { filename: 'custom-tool.js' });
}

function runSandboxed(code, args, { timeoutMs = 5000, isExpression = false } = {}) {
  const safeTimeout = Math.max(50, Math.min(30000, Number(timeoutMs) || 5000));
  let serializedArgs;
  try {
    serializedArgs = JSON.stringify(args ?? {});
  } catch {
    serializedArgs = '{}';
  }
  // Double-stringify produces a safe JS string literal for JSON.parse inside the VM.
  const serializedArgsLiteral = JSON.stringify(serializedArgs)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

  const sandbox = {
    fetch: (input, init) => {
      const opts = init && typeof init === 'object' ? { ...init } : {};
      if (!opts.signal) opts.signal = createFetchSignal(safeTimeout);
      return fetch(input, opts);
    },
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortSignal,
    console: {
      log: (...a) => console.log('[tool]', ...a),
      error: (...a) => console.error('[tool]', ...a),
    },
  };

  const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  let script;
  try {
    script = new vm.Script(buildWrappedSource(code, { isExpression, serializedArgsLiteral }), {
      filename: 'custom-tool.js',
    });
  } catch (err) {
    return Promise.reject(new Error(`Tool syntax error: ${err.message}`));
  }

  let resultPromise;
  try {
    resultPromise = script.runInContext(context, { timeout: safeTimeout });
  } catch (err) {
    return Promise.reject(new Error(`Tool code failed to start: ${err.message}`));
  }

  const wrappedResult = Promise.resolve(resultPromise);
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Tool timed out after ${safeTimeout}ms`)), safeTimeout);
    timer.unref?.();
  });

  // Prevent unhandled rejection if the losing promise rejects after race settles.
  wrappedResult.catch(() => {});

  return Promise.race([wrappedResult, timeoutPromise])
    .then((val) => normalizeValue(val))
    .finally(() => {
      if (timer) clearTimeout(timer);
    });
}

module.exports = { runSandboxed, validateToolCode };
