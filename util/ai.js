const { OpenAI } = require("openai");
const config = require("../config");

// OpenRouter is the only provider. Its URL is fixed, never user-supplied, so no SSRF guard here.
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_MODEL = "openai/gpt-6-luna"; //supports structured outputs on OpenRouter
// OpenRouter's app attribution headers
const ATTRIBUTION = {
  "HTTP-Referer": "https://github.com/christosgkoros/homepost",
  "X-Title": "Hugo note taker",
};
const CLIENT_OPTIONS = { timeout: 30_000, maxRetries: 0 };

const SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["title", "tags"],
  additionalProperties: false,
};

// The OPENAI_TOKEN / AI_GATEWAY_* setup, for users without an OpenRouter key (until #52)
function envAvailable(cfg = config) {
  return Boolean(cfg.ai_gateway_url || cfg.openai_token);
}

// A client and model for the user's OpenRouter key, else the env fallback, else null (no AI).
// `fetch` is for tests.
function createClient({ apiKey, model } = {}, { config: cfg = config, fetch } = {}) {
  const options = fetch ? { ...CLIENT_OPTIONS, fetch } : CLIENT_OPTIONS;
  if (apiKey) {
    return {
      openai: new OpenAI({
        ...options,
        baseURL: OPENROUTER_BASE_URL,
        apiKey,
        defaultHeaders: ATTRIBUTION,
      }),
      model: model || DEFAULT_MODEL,
    };
  }
  if (cfg.ai_gateway_url) {
    // The gateway holds the OpenAI key, so no bearer token is sent
    return {
      openai: new OpenAI({
        ...options,
        baseURL: cfg.ai_gateway_url,
        apiKey: cfg.ai_gateway_key, //required by the SDK, removed below
        defaultHeaders: { "fg-api-key": cfg.ai_gateway_key, Authorization: null },
      }),
      model: cfg.openai_model,
    };
  }
  if (cfg.openai_token) {
    return {
      openai: new OpenAI({ ...options, apiKey: cfg.openai_token }),
      model: cfg.openai_model,
    };
  }
  return null;
}

function prompt(note, blogDescription) {
  const blog = blogDescription ? `a blog about ${blogDescription}` : "a blog";
  return `For the following note for ${blog}:
- title: write a proper title. Keep it as simple as possible with no more than 4 words, do not use verbs and do not wrap it in quotes. The title should contribute to SEO
- tags: write a list of tags, for example apis, leadership, ai. Keep it as simple as possible with no more than 4 tags, each a single lowercase word

${note}`;
}

// Fills in whichever of title and tags is empty. `user` is { apiKey, model, blogDescription }:
// the decrypted OpenRouter key (or none, for the env fallback) and the user's settings.
// `deps` ({ config, fetch }) is for tests.
async function populateWithAI(data, user = {}, deps = {}) {
  const client = createClient(user, deps);
  if (!client) throw new Error("No AI provider is connected");

  // One call returns both; only the fields the user left empty are used
  const chatCompletion = await client.openai.chat.completions.create({
    messages: [{ role: "user", content: prompt(data.note, user.blogDescription) }],
    model: client.model,
    response_format: {
      type: "json_schema",
      json_schema: { name: "note_metadata", strict: true, schema: SCHEMA },
    },
  });
  const result = JSON.parse(chatCompletion.choices[0].message.content);

  if (data.title === "") {
    data.title = result.title;
  }
  if (data.tags === "") {
    data.tags = result.tags.join(" ");
  }

  return data;
}

// Only the message is logged or shown: the error object can carry the response body and headers
function errorMessage(error) {
  return String((error && error.message) || "Unknown error").slice(0, 300);
}

module.exports = {
  populateWithAI,
  envAvailable,
  createClient,
  errorMessage,
  OPENROUTER_BASE_URL,
  DEFAULT_MODEL,
};
