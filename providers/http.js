// Shared HTTP helpers for provider adapters.

function trimSlash(url) {
  return String(url || '').replace(/\/+$/, '');
}

function makeToolCallId(prefix, index) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${index}`;
}

function createTimeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(new Error(`Request timed out after ${ms}ms`)), ms);
  t.unref?.();
  return controller.signal;
}

async function fetchJson(url, options = {}, label = 'Provider') {
  const fetchOpts = { ...options };
  if (options.signal === undefined) delete fetchOpts.signal;

  const res = await fetch(url, fetchOpts);
  const rawText = await res.text();
  let data = null;

  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      const snippet = rawText.replace(/\s+/g, ' ').trim().slice(0, 200);
      throw new Error(`${label} returned non-JSON response (HTTP ${res.status}): ${snippet || '(empty body)'}`);
    }
  } else {
    data = {};
  }

  return { res, data };
}

module.exports = { trimSlash, makeToolCallId, createTimeoutSignal, fetchJson };
