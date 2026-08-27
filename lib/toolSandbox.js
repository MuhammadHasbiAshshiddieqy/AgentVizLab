// Runs custom-tool code inside an isolated V8 context (node:vm) instead of
// Node's global scope. Unlike `new Function()`, a vm context has no `process`,
// `require`, `Buffer`, `global`, or `module` unless explicitly added -- only
// what's listed in `sandbox` below is reachable from tool code.
//
// This is context isolation + a timeout, NOT a hardened security boundary --
// Node's own docs don't guarantee `vm` is safe against determined attackers.
// It closes off the most obvious escapes (env vars via `process.env`,
// filesystem/network access via `require`) for local, single-user use; it
// does not make it safe to run untrusted code from strangers. For that, use
// a separate process or `isolated-vm` instead.

const vm = require('node:vm');

function runSandboxed(code, args, { timeoutMs = 5000 } = {}) {
  const sandbox = {
    args,
    fetch: (...a) => fetch(...a),
    URL,
    console: {
      log: (...a) => console.log('[tool]', ...a),
      error: (...a) => console.error('[tool]', ...a),
    },
  };
  const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  const script = new vm.Script(`(async () => { "use strict";\n${code}\n})()`, { filename: 'custom-tool.js' });

  let resultPromise;
  try {
    resultPromise = script.runInContext(context, { timeout: timeoutMs });
  } catch (err) {
    return Promise.reject(new Error(`Tool code failed to start: ${err.message}`));
  }

  const timeout = new Promise((_, reject) => {
    const t = setTimeout(() => reject(new Error(`Tool timed out after ${timeoutMs}ms`)), timeoutMs);
    t.unref?.();
  });
  return Promise.race([Promise.resolve(resultPromise), timeout]);
}

module.exports = { runSandboxed };
