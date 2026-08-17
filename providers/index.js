const openai = require('./openai');
const anthropic = require('./anthropic');
const ollama = require('./ollama');

const REGISTRY = { openai, anthropic, ollama };

const DEFAULT_MODELS = {
  openai: { chat: 'gpt-4o-mini', embed: 'text-embedding-3-small' },
  anthropic: { chat: 'claude-sonnet-4-5-20250929', embed: null },
  ollama: { chat: 'gemma4:e2b-mlx', embed: 'nomic-embed-text-v2-moe' },
};

// Resolves an adapter + the credentials/config it needs from env + per-request overrides.
function resolveProvider(providerName, config = {}) {
  const adapter = REGISTRY[providerName];
  if (!adapter) throw new Error(`Unknown provider "${providerName}". Expected one of: ${Object.keys(REGISTRY).join(', ')}`);

  if (providerName === 'openai') {
    return { adapter, ctx: { apiKey: config.apiKey || process.env.OPENAI_API_KEY } };
  }
  if (providerName === 'anthropic') {
    return { adapter, ctx: { apiKey: config.apiKey || process.env.ANTHROPIC_API_KEY } };
  }
  if (providerName === 'ollama') {
    return { adapter, ctx: { baseUrl: config.baseUrl || process.env.OLLAMA_BASE_URL || 'http://localhost:11434' } };
  }
  return { adapter, ctx: {} };
}

async function chat(providerName, { model, messages, tools, config }) {
  const { adapter, ctx } = resolveProvider(providerName, config);
  return adapter.chat({ ...ctx, model, messages, tools });
}

async function embed(providerName, { model, texts, config }) {
  const { adapter, ctx } = resolveProvider(providerName, config);
  return adapter.embed({ ...ctx, model, texts });
}

module.exports = { chat, embed, DEFAULT_MODELS, REGISTRY: Object.keys(REGISTRY) };
