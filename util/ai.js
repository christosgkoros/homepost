const { OpenAI } = require("openai");
const { stripPhotoRefs } = require("./images");
const { isUsableTag } = require("./formatting");

// OpenRouter is the only provider. Its URL is fixed, never user-supplied, so no SSRF guard here.
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_MODEL = "openai/gpt-6-luna"; //supports structured outputs on OpenRouter
// OpenRouter's app attribution headers
const ATTRIBUTION = {
  "HTTP-Referer": "https://github.com/christosgkoros/homepost",
  "X-Title": "Homepost",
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

// A client and model for the user's OpenRouter key, or null (no AI) without one.
// `fetch` is for tests.
/**
 * @param {{ apiKey?: string, model?: string }} [user]
 * @param {{ fetch?: typeof globalThis.fetch }} [deps]
 */
function createClient({ apiKey, model } = {}, { fetch } = {}) {
  if (!apiKey) return null;
  const options = fetch ? { ...CLIENT_OPTIONS, fetch } : CLIENT_OPTIONS;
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

function prompt(note, blogDescription) {
  const blog = blogDescription ? `a blog about ${blogDescription}` : "a blog";
  return `For the following note for ${blog}:
- title: write a proper title. Keep it as simple as possible with no more than 4 words, do not use verbs and do not wrap it in quotes. The title should contribute to SEO
- tags: write a list of tags, for example apis, leadership, ai. Keep it as simple as possible with no more than 4 tags, each a single lowercase word

${note}`;
}

// Fills in whichever of title and tags is empty. `user` is { apiKey, model, blogDescription }:
// the decrypted OpenRouter key and the user's settings. `deps` ({ fetch }) is for tests.
async function populateWithAI(data, user = {}, deps = {}) {
  const client = createClient(user, deps);
  if (!client) throw new Error("No AI provider is connected");

  // One call returns both; only the fields the user left empty are used
  const chatCompletion = await client.openai.chat.completions.create({
    // Photo references mean nothing to the model
    messages: [{ role: "user", content: prompt(stripPhotoRefs(data.note), user.blogDescription) }],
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
    // Emoji- or punctuation-only tags would be dropped at publish anyway; don't suggest them
    data.tags = result.tags.filter(isUsableTag).join(" ");
  }

  return data;
}

// Only the message is logged or shown: the error object can carry the response body and headers
function errorMessage(error) {
  return String((error && error.message) || "Unknown error").slice(0, 300);
}

module.exports = {
  populateWithAI,
  createClient,
  errorMessage,
  OPENROUTER_BASE_URL,
  DEFAULT_MODEL,
};
