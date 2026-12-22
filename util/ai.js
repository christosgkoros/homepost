// Title and tag suggestions from the user's own OpenAI-compatible provider. Nothing here falls
// back to an operator key: with no base URL and model, the composer asks for title and tags.
const { OpenAI } = require("openai");
const safeFetch = require("./safeFetch");

const AI_KEY_FIELD = "ai_api_key"; //the field in the secrets table
const TIMEOUT_MS = 30_000;
const MAX_DESCRIPTION = 300;

const SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["title", "tags"],
  additionalProperties: false,
};

// Base URL and model are needed; some gateways need no key
function isConfigured(ai) {
  return Boolean(ai && ai.baseUrl && ai.model);
}

// Every request goes through the SSRF guard; the SDK's abort signal is dropped, safeFetch times out
function guardedFetch(url, { method, headers, body } = {}) {
  return safeFetch(String(url), { method, headers, body, timeoutMs: TIMEOUT_MS });
}

function client({ baseUrl, apiKey }, fetchImpl = guardedFetch) {
  return new OpenAI({
    baseURL: baseUrl,
    apiKey: apiKey || "none", //required by the SDK; the header is dropped below when there is no key
    defaultHeaders: apiKey ? undefined : { Authorization: null },
    fetch: fetchImpl,
    maxRetries: 0,
    timeout: TIMEOUT_MS,
  });
}

// The provider's own message (or the SSRF guard's) without the response body or headers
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
async function populateWithAI(data, ai, fetchImpl) {
  const completion = await client(ai, fetchImpl).chat.completions.create({
    messages: [{ role: "user", content: prompt(data.note, ai.blogDescription) }],
    model: ai.model,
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

// A minimal call that checks the URL, key and model together: { ok, message }
async function testConnection(ai, fetchImpl) {
  if (!isConfigured(ai)) return { ok: false, message: "Save a base URL and model first." };
  try {
    await client(ai, fetchImpl).chat.completions.create({
      messages: [{ role: "user", content: "Reply with the single word OK." }],
      model: ai.model,
    });
    return { ok: true, message: `Connected to ${ai.model}.` };
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}

// Only the last 4 characters, and only of keys long enough that they reveal little
function maskKey(key) {
  if (!key) return "";
  return key.length >= 12 ? `…${key.slice(-4)}` : "…";
}

function hasControlChars(value) {
  return [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
}

// The AI section of the settings form: { values, key, removeKey, errors }
function parseAiForm(body = {}) {
  const field = (name) => (typeof body[name] === "string" ? body[name].trim() : "");
  const values = {
    aiBaseUrl: field("ai_base_url").replace(/\/+$/, ""),
    aiModel: field("ai_model"),
    blogDescription: field("blog_description").replace(/\s+/g, " "),
  };
  const key = field("ai_key");
  const removeKey = body.ai_key_remove === "on";
  const errors = [];

  if (values.aiBaseUrl) {
    let url;
    try {
      url = new URL(values.aiBaseUrl);
    } catch {
      errors.push("The base URL must be a full URL, like https://api.openai.com/v1.");
    }
    if (url && url.protocol !== "https:") errors.push("The base URL must be an https URL.");
    if (url && (url.username || url.password))
      errors.push("Leave credentials out of the base URL.");
  }
  if (values.aiBaseUrl.length > 2000) errors.push("The base URL is too long.");
  if (values.aiModel.length > 200 || hasControlChars(values.aiModel)) {
    errors.push("Enter a model name such as gpt-4o-mini.");
  }
  if (Boolean(values.aiBaseUrl) !== Boolean(values.aiModel)) {
    errors.push("Enter both a base URL and a model, or leave both empty.");
  }
  if (values.blogDescription.length > MAX_DESCRIPTION) {
    errors.push(`Keep the blog description under ${MAX_DESCRIPTION} characters.`);
  }
  if (key.length > 1000 || /\s/.test(key) || hasControlChars(key)) {
    errors.push("That API key doesn't look right: it can't contain spaces.");
  }
  return { values, key, removeKey, errors };
}

module.exports = populateWithAI;
module.exports.populateWithAI = populateWithAI;
module.exports.testConnection = testConnection;
module.exports.isConfigured = isConfigured;
module.exports.maskKey = maskKey;
module.exports.parseAiForm = parseAiForm;
module.exports.errorMessage = errorMessage;
module.exports.guardedFetch = guardedFetch;
module.exports.AI_KEY_FIELD = AI_KEY_FIELD;
module.exports.MAX_DESCRIPTION = MAX_DESCRIPTION;
