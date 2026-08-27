// Tool registry: default tools (mocked -- deterministic, zero external calls,
// so they always work regardless of network/sandbox restrictions) plus
// user-defined custom tools (JS function body, executed with new Function()).
//
// Want a default tool to hit a real API instead? Just edit its `execute()`
// below (or register it as a custom tool from the UI with real fetch calls) --
// mocking here is a default for reliability, not a hard limitation.
//
// NOTE on security: custom tool code runs in an isolated node:vm context
// (see lib/toolSandbox.js) with no access to process/require/Buffer/global
// and a timeout, so it can't read env vars or touch the filesystem the way
// Node's plain `Function` constructor could. That's context isolation, not a
// hardened sandbox -- still fine only for local, single-user experimentation
// (what this app is for), and must never be exposed on a shared/public server
// without a real process boundary (isolated-vm, a subprocess with restricted
// permissions, etc).

const { runSandboxed } = require('./toolSandbox');

const customTools = new Map(); // name -> { name, description, parameters, code }

// Small deterministic hash so the same input always mocks the same output
// (nicer for demoing/debugging than pure Math.random()).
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
      // Deterministic-ish: rotates based on the minute, so repeated calls in a
      // demo session mostly stay stable but it's not hardcoded to one city.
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
      const h = hash(city.toLowerCase().trim());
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
  return [...DEFAULT_TOOLS, ...customTools.values()].map(({ name, description, parameters, isDefault, mocked }) => ({
    name,
    description,
    parameters,
    isDefault: !!isDefault,
    mocked: !!mocked,
  }));
}

// Accepts either a bare function BODY (statements, e.g. `return { ok: true };`
// -- the original/legacy style) or a complete function written as a user
// naturally would (`function(args) { ... }`, `async function foo(args) { ... }`,
// `(args) => { ... }`, or a concise arrow `args => expr`). Whichever style is
// pasted, this extracts just the statements so `execute()` can wrap them
// uniformly -- so "write real code" isn't limited to a single return line.
function extractFunctionBody(code) {
  const trimmed = code.trim();

  let m = trimmed.match(/^(?:async\s+)?function\s*[a-zA-Z0-9_$]*\s*\([^)]*\)\s*\{([\s\S]*)\}\s*;?\s*$/);
  if (m) return m[1];

  m = trimmed.match(/^(?:async\s+)?(?:\([^)]*\)|[a-zA-Z0-9_$]+)\s*=>\s*\{([\s\S]*)\}\s*;?\s*$/);
  if (m) return m[1];

  m = trimmed.match(/^(?:async\s+)?(?:\([^)]*\)|[a-zA-Z0-9_$]+)\s*=>\s*([\s\S]+?);?\s*$/);
  if (m) return `return (${m[1]});`;

  return code; // plain statement list -- used as-is (original behavior)
}

function addCustomTool({ name, description, parameters, code }) {
  if (!name || !/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(name)) {
    throw new Error('Tool name must be a valid identifier, e.g. "lookupOrder"');
  }
  if (DEFAULT_TOOLS.some((t) => t.name === name)) {
    throw new Error(`"${name}" is a default tool name -- pick another`);
  }
  const body = extractFunctionBody(code);
  customTools.set(name, {
    name,
    description: description || '',
    parameters: parameters || { type: 'object', properties: {} },
    code,
    execute: (args) => runSandboxed(body, args),
  });
  return listTools();
}

function removeCustomTool(name) {
  customTools.delete(name);
  return listTools();
}

async function executeTool(name, args) {
  const tool = DEFAULT_TOOLS.find((t) => t.name === name) || customTools.get(name);
  if (!tool) throw new Error(`Unknown tool "${name}"`);
  return tool.execute(args || {});
}

module.exports = { listTools, addCustomTool, removeCustomTool, executeTool };
