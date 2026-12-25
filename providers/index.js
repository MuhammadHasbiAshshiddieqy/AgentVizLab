const openai = require('./openai');
const anthropic = require('./anthropic');
const ollama = require('./ollama');
const google = require('./google');
const { trimSlash } = require('./http');

const REGISTRY = { openai, anthropic, ollama, google };

const DEFAULT_MODELS = {
  openai: { chat: 'gpt-4o-mini', embed: 'text-embedding-3-small' },
  anthropic: { chat: 'claude-sonnet-4-5-20250929', embed: null },
  ollama: { chat: 'gemma4:e2b-mlx', embed: 'nomic-embed-text-v2-moe' },
  google: { chat: 'gemini-2.5-flash', embed: 'gemini-embedding-001' },
};

function resolveCreds(providerName, config = {}) {
  if (providerName === 'openai') {
    return { apiKey: config?.apiKey || process.env.OPENAI_API_KEY || null, baseUrl: null };
  }
  if (providerName === 'anthropic') {
    return { apiKey: config?.apiKey || process.env.ANTHROPIC_API_KEY || null, baseUrl: null };
  }
  if (providerName === 'ollama') {
    return { apiKey: null, baseUrl: trimSlash(config?.baseUrl || process.env.OLLAMA_BASE_URL || 'http://localhost:11434') };
  }
  if (providerName === 'google') {
    return { apiKey: config?.apiKey || process.env.GOOGLE_API_KEY || null, baseUrl: null };
  }
  return { apiKey: null, baseUrl: null };
}

function getConfiguredProviders() {
  return {
    openai: Boolean(process.env.OPENAI_API_KEY),
    anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
    google: Boolean(process.env.GOOGLE_API_KEY),
    ollama: true,
  };
}

// Resolves an adapter + the credentials/config it needs from env + per-request overrides.
function resolveProvider(providerName, config = {}) {
  const adapter = REGISTRY[providerName];
  if (!adapter) {
    throw new Error(`Unknown provider "${providerName}". Expected one of: ${Object.keys(REGISTRY).join(', ')}`);
  }
  const creds = resolveCreds(providerName, config);
  if (providerName === 'ollama') {
    return { adapter, ctx: { baseUrl: creds.baseUrl } };
  }
  return { adapter, ctx: { apiKey: creds.apiKey } };
}

async function chat(providerName, { model, messages, tools, config, temperature, maxTokens, signal }) {
  const { adapter, ctx } = resolveProvider(providerName, config);
  return adapter.chat({ ...ctx, model, messages, tools, temperature, maxTokens, signal });
}

async function embed(providerName, { model, texts, config, signal }) {
  const { adapter, ctx } = resolveProvider(providerName, config);
  return adapter.embed({ ...ctx, model, texts, signal });
}

async function listOllamaModels(baseUrl) {
  return ollama.listModels(baseUrl || process.env.OLLAMA_BASE_URL || 'http://localhost:11434');
}

module.exports = {
  chat,
  embed,
  listOllamaModels,
  resolveCreds,
  getConfiguredProviders,
  DEFAULT_MODELS,
  REGISTRY: Object.keys(REGISTRY),
};
