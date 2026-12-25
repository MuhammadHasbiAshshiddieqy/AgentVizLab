// Tool registry: default tools (mocked -- deterministic, zero external calls,
// so they always work regardless of network/sandbox restrictions) plus
// user-defined custom tools executed in an isolated node:vm context
// (see lib/toolSandbox.js).
//
// NOTE on security: custom tool code runs inside `node:vm` with a timeout,
// realm-isolated args, and no access to process/require/Buffer/global. That is
// context isolation, not a hardened sandbox -- fine for local, single-user
// experimentation, never for exposing untrusted code on a public server.

const vm = require('node:vm');
const { runSandboxed, validateToolCode } = require('./toolSandbox');

const customTools = new Map(); // name -> { name, description, parameters, code, compiled }

// Small deterministic hash so the same input always mocks the same output.
function hash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h << 5) - h + str.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h);
}

const MOCK_CITIES = [
  { city: 'Jakarta', region: 'Jakarta', country: 'Indonesia' },
  { city: 'Singapore', region: 'Singapore', country: 'Singapore' },
  { city: 'Bandung', region: 'West Java', country: 'Indonesia' },
  { city: 'Yogyakarta', region: 'Yogyakarta', country: 'Indonesia' },
];

const WEATHER_CONDITIONS = ['Clear sky', 'Partly cloudy', 'Overcast', 'Light rain', 'Thunderstorm', 'Sunny'];

const DEFAULT_TOOLS = [
  {
    name: 'getCurrentLocation',
    description: '[mocked] Get the current city (approximate) of the user running this server. No external network call -- returns deterministic sample data.',
    parameters: { type: 'object', properties: {}, required: [] },
    isDefault: true,
    mocked: true,
    async execute() {
      const pick = MOCK_CITIES[Math.floor(Date.now() / 60000) % MOCK_CITIES.length];
      return { ...pick, source: 'mocked (no external API call)' };
    },
  },
  {
    name: 'getWeather',
    description: '[mocked] Get current weather for a given city name. No external network call -- returns deterministic sample data derived from the city name.',
    parameters: {
      type: 'object',
      properties: { city: { type: 'string', description: 'City name, e.g. "Jakarta"' } },
      required: ['city'],
    },
    isDefault: true,
    mocked: true,
    async execute({ city }) {
      if (!city) throw new Error('city is required');
      const h = hash(String(city).toLowerCase().trim());
      const temperature = 18 + (h % 15); // 18-32 C
      const condition = WEATHER_CONDITIONS[h % WEATHER_CONDITIONS.length];
      const windspeed = 5 + (h % 20);
      return {
        location: city,
        temperature,
        unit: 'celsius',
        condition,
        windspeed,
        source: 'mocked (no external API call)',
      };
    },
  },
];

function listTools() {
  return [...DEFAULT_TOOLS, ...customTools.values()].map(({ name, description, parameters, isDefault, mocked, code }) => ({
    name,
    description,
    parameters,
    isDefault: !!isDefault,
    mocked: !!mocked,
    ...(isDefault ? {} : { code }),
  }));
}

// Supports both complete JS function/arrow expressions (including custom param
// names like `function(input) { ... }`, destructuring `({ city }) => ...`, or
// concise arrows `a => a.x + 1`) AND legacy bare statement lists referencing `args`.
function compileToolCode(code) {
  if (typeof code !== 'string' || !code.trim()) {
    throw new Error('Tool implementation code is required');
  }
  const trimmed = code.trim();
  const withoutTrailingSemi = trimmed.replace(/;\s*$/, '');

  const looksLikeFunction = /^(?:async\s+)?function\b/.test(withoutTrailingSemi);
  const looksLikeArrow = /^(?:async\s+)?(?:\([^)]*\)|[a-zA-Z_$][a-zA-Z0-9_$]*)\s*=>/.test(withoutTrailingSemi);

  if (looksLikeFunction || looksLikeArrow) {
    try {
      new vm.Script(`(\n${withoutTrailingSemi}\n)`, { filename: 'custom-tool-probe.js' });
      validateToolCode(withoutTrailingSemi, true);
      return { code: withoutTrailingSemi, isExpression: true };
    } catch {
      // May be a helper function declaration followed by statements; fall back to body mode.
    }
  }

  validateToolCode(code, false);
  return { code, isExpression: false };
}

function validateToolName(name) {
  if (!name || !/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name)) {
    throw new Error('Tool name must be a valid identifier, e.g. "lookupOrder"');
  }
}

function normalizeParameters(parameters) {
  if (!parameters || typeof parameters !== 'object') {
    return { type: 'object', properties: {} };
  }
  return {
    type: 'object',
    properties: parameters.properties && typeof parameters.properties === 'object' ? parameters.properties : {},
    ...(Array.isArray(parameters.required) && parameters.required.length ? { required: parameters.required } : {}),
  };
}

function addCustomTool({ name, description, parameters, code }) {
  validateToolName(name);
  if (DEFAULT_TOOLS.some((t) => t.name === name)) {
    throw new Error(`"${name}" is a default tool name -- pick another`);
  }
  const compiled = compileToolCode(code);
  customTools.set(name, {
    name,
    description: description || '',
    parameters: normalizeParameters(parameters),
    code,
    compiled,
    execute: (args) => runSandboxed(compiled.code, args, { isExpression: compiled.isExpression }),
  });
  return listTools();
}

function updateCustomTool(name, { description, parameters, code } = {}) {
  if (DEFAULT_TOOLS.some((t) => t.name === name)) {
    throw new Error(`"${name}" is a default tool and cannot be modified`);
  }
  const existing = customTools.get(name);
  if (!existing) {
    throw new Error(`Custom tool "${name}" not found`);
  }
  const nextCode = code !== undefined ? code : existing.code;
  const compiled = compileToolCode(nextCode);
  customTools.set(name, {
    ...existing,
    description: description !== undefined ? description : existing.description,
    parameters: parameters !== undefined ? normalizeParameters(parameters) : existing.parameters,
    code: nextCode,
    compiled,
    execute: (args) => runSandboxed(compiled.code, args, { isExpression: compiled.isExpression }),
  });
  return listTools();
}

function removeCustomTool(name) {
  if (DEFAULT_TOOLS.some((t) => t.name === name)) {
    throw new Error(`"${name}" is a default tool and cannot be removed`);
  }
  customTools.delete(name);
  return listTools();
}

async function executeTool(name, args) {
  const tool = DEFAULT_TOOLS.find((t) => t.name === name) || customTools.get(name);
  if (!tool) throw new Error(`Unknown tool "${name}"`);
  return tool.execute(args || {});
}

async function testTool({ name, code, args = {} } = {}) {
  const started = Date.now();
  try {
    let result;
    if (typeof code === 'string' && code.trim()) {
      const compiled = compileToolCode(code);
      result = await runSandboxed(compiled.code, args || {}, { isExpression: compiled.isExpression });
    } else if (name) {
      result = await executeTool(name, args || {});
    } else {
      throw new Error('Provide either "name" or "code" to test a tool');
    }
    return { ok: true, result, error: null, durationMs: Date.now() - started };
  } catch (err) {
    return { ok: false, result: null, error: err.message, durationMs: Date.now() - started };
  }
}

module.exports = {
  listTools,
  addCustomTool,
  updateCustomTool,
  removeCustomTool,
  executeTool,
  testTool,
  compileToolCode,
};
