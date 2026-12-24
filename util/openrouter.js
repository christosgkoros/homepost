// OpenRouter's OAuth (PKCE) and key/model APIs.
//
// The host is fixed (openrouter.ai), never user-supplied, so plain fetch is used rather than
// util/safeFetch.js, but redirects are refused and every call has a timeout. Errors carry the
// HTTP status only, never a response body or a key, so they are safe to log.
const crypto = require("node:crypto");

const AUTH_URL = "https://openrouter.ai/auth";
const API_URL = "https://openrouter.ai/api/v1";
const KEY_LABEL = "Homepost";
const TIMEOUT_MS = 10_000;
const MODELS_TTL_MS = 60 * 60 * 1000;
const KEY_INFO_FIELDS = ["label", "usage", "limit", "limit_remaining", "is_free_tier"];

class OpenRouterError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, cause?: unknown }} [options]
   */
  constructor(message, { status, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "OpenRouterError";
    if (status !== undefined) this.status = status;
  }
}

function base64url(buffer) {
  return Buffer.from(buffer).toString("base64url");
}

/** The S256 challenge for a PKCE verifier: base64url(SHA-256(verifier)). */
function codeChallenge(codeVerifier) {
  return base64url(crypto.createHash("sha256").update(codeVerifier).digest());
}

/** A fresh PKCE pair: the verifier is 32 random bytes, base64url. */
function createPkce() {
  const codeVerifier = base64url(crypto.randomBytes(32));
  return { codeVerifier, codeChallenge: codeChallenge(codeVerifier) };
}

/** The URL to send the user to; OpenRouter redirects back to callbackUrl with ?code=… */
function authorizeUrl({ callbackUrl, codeChallenge: challenge, state }) {
  if (!callbackUrl) throw new Error("authorizeUrl needs a callbackUrl");
  if (!challenge) throw new Error("authorizeUrl needs a codeChallenge");
  if (!state) throw new Error("authorizeUrl needs a state");
  const query = new URLSearchParams({
    callback_url: callbackUrl,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    key_label: KEY_LABEL,
  });
  return `${AUTH_URL}?${query}`;
}

/**
 * @param {object} [options]
 * @param {Function} [options.fetch] fetch-like; override only in tests
 * @param {Function} [options.now] clock in ms, for the model cache; override only in tests
 * @param {number} [options.timeoutMs]
 */
function createOpenRouterClient({
  fetch = globalThis.fetch,
  now = Date.now,
  timeoutMs = TIMEOUT_MS,
} = {}) {
  let modelsCache = null; // { models, expiresAt }

  // Sends a request and returns the parsed JSON body; throws without including the body
  /**
   * @param {string} path
   * @param {{ method?: string, key?: string, json?: object, action: string }} options
   * @returns {Promise<any>}
   */
  async function request(path, { method = "GET", key, json, action }) {
    const headers = { accept: "application/json" };
    let body;
    if (key) headers.authorization = `Bearer ${key}`;
    if (json) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(json);
    }
    let response;
    try {
      response = await fetch(`${API_URL}${path}`, {
        method,
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const reason = err && err.name === "TimeoutError" ? "timed out" : "network error";
      throw new OpenRouterError(`OpenRouter ${action} failed: ${reason}`);
    }
    if (!response.ok) {
      throw new OpenRouterError(`OpenRouter ${action} failed: HTTP ${response.status}`, {
        status: response.status,
      });
    }
    try {
      return await response.json();
    } catch {
      throw new OpenRouterError(`OpenRouter ${action} failed: the response was not JSON`, {
        status: response.status,
      });
    }
  }

  /** @returns {Promise<string>} the new API key */
  async function exchangeCode({ code, codeVerifier }) {
    const action = "code exchange";
    // The PKCE guide sends no bearer key here (the API reference says otherwise; see #78)
    const data = await request("/auth/keys", {
      method: "POST",
      action,
      json: { code, code_verifier: codeVerifier, code_challenge_method: "S256" },
    });
    if (!data || typeof data.key !== "string" || !data.key) {
      throw new OpenRouterError(`OpenRouter ${action} failed: the response had no key`);
    }
    return data.key;
  }

  /** @returns {Promise<Record<string, any>>} label, usage, limit, limit_remaining, is_free_tier */
  async function keyInfo(key) {
    if (!key) throw new Error("keyInfo needs a key");
    const data = await request("/key", { key, action: "key check" });
    const info = (data && data.data) || {};
    return Object.fromEntries(KEY_INFO_FIELDS.map((field) => [field, info[field]]));
  }

  /** Models that support structured outputs, cached for an hour. @returns {Promise<{ id, name }[]>} */
  async function listModels() {
    if (modelsCache && now() < modelsCache.expiresAt) return modelsCache.models;
    const data = await request("/models?supported_parameters=structured_outputs", {
      action: "model list",
    });
    const list = Array.isArray(data && data.data) ? data.data : [];
    const models = list
      .filter((model) => model && typeof model.id === "string" && model.id)
      .map((model) => ({
        id: model.id,
        name: typeof model.name === "string" ? model.name : model.id,
      }));
    modelsCache = { models, expiresAt: now() + MODELS_TTL_MS };
    return models;
  }

  return { authorizeUrl, exchangeCode, keyInfo, listModels };
}

module.exports = {
  createOpenRouterClient,
  createPkce,
  codeChallenge,
  authorizeUrl,
  OpenRouterError,
  MODELS_TTL_MS,
};
