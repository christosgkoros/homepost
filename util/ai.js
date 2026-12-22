// Title and tag suggestions from an OpenAI-compatible provider: the user's own (base URL, model,
// optional key), or the operator's env configuration as a fallback until #52 removes it. Both go
// through the same client, and every request goes through the SSRF guard.
const { OpenAI } = require("openai");
const guard = require("./safeFetch"); //called as guard.safeFetch so tests can watch it

const AI_KEY_FIELD = "ai_key"; //the field in the secrets table
const TIMEOUT_MS = 30_000;
const OPENAI_BASE_URL = "https://api.openai.com/v1";
const ENV_BLOG_DESCRIPTION = "apis, software and working in tech"; //what the env setup's prompt said

const SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["title", "tags"],
  additionalProperties: false,
};

// A base URL and a model are enough; some providers need no key
function isConfigured(provider) {
  return Boolean(provider && provider.baseUrl && provider.model);
}

function userProvider(settings) {
  return {
    baseUrl: settings && settings.aiBaseUrl,
    model: settings && settings.aiModel,
    blogDescription: (settings && settings.blogDescription) || "",
  };
}

// The env configuration (OPENAI_TOKEN, or AI_GATEWAY_URL/AI_GATEWAY_KEY), or null when unset
function envProvider(config) {
  if (config.ai_gateway_url) {
    // The gateway holds the OpenAI key and wants its own on fg-api-key, with no bearer token
    return {
      baseUrl: config.ai_gateway_url,
      model: config.openai_model,
      apiKey: "",
      headers: config.ai_gateway_key ? { "fg-api-key": config.ai_gateway_key } : {},
      blogDescription: ENV_BLOG_DESCRIPTION,
    };
  }
  if (config.openai_token) {
    return {
      baseUrl: OPENAI_BASE_URL,
      model: config.openai_model,
      apiKey: config.openai_token,
      blogDescription: ENV_BLOG_DESCRIPTION,
    };
  }
  return null;
}

// Whether the composer can suggest anything, without decrypting the key
function aiAvailable(settings, config) {
  return isConfigured(userProvider(settings)) || envProvider(config) !== null;
}

// The provider to call: the user's settings win, then the env fallback, else null.
// loadKey() returns the user's decrypted key, or "" when they saved none.
async function resolveProvider(settings, config, loadKey) {
  const own = userProvider(settings);
  if (isConfigured(own)) return { ...own, apiKey: (await loadKey()) || "" };
  return envProvider(config);
}

// The SDK's fetch, through the SSRF guard. Its abort signal is dropped: safeFetch times out itself.
function guardedFetch(url, { method, headers, body } = {}) {
  return guard.safeFetch(String(url), {
    method,
    headers: Object.fromEntries(new Headers(headers || {})),
    body,
    timeoutMs: TIMEOUT_MS,
  });
}

function client({ baseUrl, apiKey, headers }, fetchImpl = guardedFetch) {
  return new OpenAI({
    baseURL: baseUrl,
    apiKey: apiKey || "none", //required by the SDK; the header is dropped below without a key
    defaultHeaders: { ...headers, ...(apiKey ? {} : { Authorization: null }) },
    fetch: fetchImpl,
    maxRetries: 0,
    timeout: TIMEOUT_MS,
  });
}

// The provider's own message (or the SSRF guard's), without the response body or headers
function errorMessage(error) {
  const cause = error && error.cause;
  const message = (cause && cause.name === "SafeFetchError" ? cause : error)?.message;
  return String(message || "Unknown error").slice(0, 300);
}

function prompt(note, blogDescription) {
  const blog = blogDescription ? `a blog described as "${blogDescription}"` : "a blog";
  return `For the following note for ${blog}:
- title: write a proper title. Keep it as simple as possible with no more than 4 words, do not use verbs and do not wrap it in quotes. The title should contribute to SEO
- tags: write a list of tags, for example apis, leadership, ai. Keep it as simple as possible with no more than 4 tags, each a single lowercase word

${note}`;
}

// One call returns both; only the fields the user left empty are filled in
async function populateWithAI(data, provider, fetchImpl) {
  const completion = await client(provider, fetchImpl).chat.completions.create({
    messages: [{ role: "user", content: prompt(data.note, provider.blogDescription) }],
    model: provider.model,
    response_format: {
      type: "json_schema",
      json_schema: { name: "note_metadata", strict: true, schema: SCHEMA },
    },
  });
  const result = JSON.parse(completion.choices[0].message.content);
  if (data.title === "") data.title = result.title;
  if (data.tags === "") data.tags = result.tags.join(" ");
  return data;
}

module.exports = populateWithAI;
module.exports.populateWithAI = populateWithAI;
module.exports.isConfigured = isConfigured;
module.exports.envProvider = envProvider;
module.exports.aiAvailable = aiAvailable;
module.exports.resolveProvider = resolveProvider;
module.exports.guardedFetch = guardedFetch;
module.exports.errorMessage = errorMessage;
module.exports.AI_KEY_FIELD = AI_KEY_FIELD;
module.exports.TIMEOUT_MS = TIMEOUT_MS;
