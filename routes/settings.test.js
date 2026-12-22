import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");

// The real app.js with Postgres stubbed (as in routes/csrf.test.js), signed in through a
// shared session so every request carries the same CSRF token
const config = require("../config");
config.express_session_secret = "test-secret";
config.database_url = "postgres://test:test@127.0.0.1:1/unused"; //never connected: query is stubbed
const { getPool } = require("../db/pool");
const { createSecrets, LocalKeyWrapper } = require("../util/secrets");
const ai = require("../util/ai");
const app = require("../app");

const USER = { id: "1", github_user_id: "42", github_login: "mona", name: "Mona" };
const KEY = "sk-test-abcdefghijklmnop1234";
let settingsRow;
let updates;
let secretRow; //the stored AI key record, or null
let aiUpdates;

// Real encryption with a local master key and data keys kept in memory
function memorySecrets() {
  const keys = [];
  return createSecrets({
    keyWrapper: new LocalKeyWrapper(Buffer.alloc(32, 7).toString("base64")),
    keyStore: {
      currentKey: async () => keys.at(-1) || null,
      getKey: async (_userId, version) => keys.find((k) => k.key_version === version) || null,
      addKey: async (_userId, key_version, wrapped_key) => {
        keys.push({ key_version, wrapped_key });
        return keys.at(-1);
      },
    },
  });
}

beforeEach(() => {
  settingsRow = {
    installation_id: "7",
    repo_id: "8",
    repo_full_name: "mona/blog",
    content_dir: null,
    front_matter: null,
    url_template: null,
    branch: null,
    draft: false,
    ai_base_url: null,
    ai_model: null,
    blog_description: null,
  };
  updates = [];
  aiUpdates = [];
  secretRow = null;
  app.locals.secrets = memorySecrets();
  vi.spyOn(getPool(config.database_url), "query").mockImplementation(async (sql, params) => {
    if (sql.includes("FROM users")) return { rows: [USER] };
    if (sql.includes("FROM settings")) return { rows: settingsRow ? [settingsRow] : [] };
    if (sql.includes("UPDATE settings SET content_dir")) {
      updates.push(params);
      return { rows: [] };
    }
    if (sql.includes("UPDATE settings SET ai_base_url")) {
      aiUpdates.push(params);
      return { rows: [] };
    }
    if (sql.includes("SELECT iv")) return { rows: secretRow ? [secretRow] : [] };
    if (sql.includes("INSERT INTO secrets")) {
      const [, field, iv, ciphertext, tag, key_version] = params;
      expect(field).toBe("ai_api_key");
      secretRow = { iv, ciphertext, tag, key_version };
      return { rows: [] };
    }
    if (sql.includes("DELETE FROM secrets")) {
      secretRow = null;
      return { rows: [] };
    }
    throw new Error(`Unexpected query in test: ${sql}`);
  });
});

async function storeKey(key = KEY) {
  secretRow = await app.locals.secrets.encryptSecret(USER.id, "ai_api_key", key);
}

afterEach(() => vi.restoreAllMocks());

function signedIn() {
  const session = { passport: { user: USER.id }, save: (done) => done() };
  const outer = express();
  outer.use((req, res, next) => {
    req.session = session;
    next();
  });
  outer.use(app);
  return outer;
}

async function tokenFrom(agent) {
  const page = await request(agent).get("/settings");
  expect(page.status).toBe(200);
  return page.text.match(/name="_csrf" value="([\w-]+)"/)[1];
}

const VALID = {
  content_dir: "content/posts/",
  front_matter: "yaml",
  url_template: "https://blog.example/{yyyy}/{mm}/{dd}/{slug}/",
  branch: "live",
  draft: "on",
};

async function save(fields, path = "/settings") {
  const agent = signedIn();
  const _csrf = await tokenFrom(agent);
  return request(agent)
    .post(path)
    .type("form")
    .send({ _csrf, ...fields });
}

const AI = {
  ai_base_url: "https://llm.example/v1/",
  ai_model: "small-model",
  blog_description: "  Notes on   APIs ",
};

function configureAi() {
  settingsRow.ai_base_url = "https://llm.example/v1";
  settingsRow.ai_model = "small-model";
  settingsRow.blog_description = "Notes on APIs";
}

describe("/settings", () => {
  it("sends signed-out visitors to sign in", async () => {
    const res = await request(app).get("/settings");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");
  });

  it("sends a user without settings to /setup", async () => {
    settingsRow = null;
    const res = await request(signedIn()).get("/settings");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/setup");
  });

  it("shows the current settings with defaults, the CSRF token and the top bar link", async () => {
    const host = config.hugo_host;
    config.hugo_host = "https://blog.example";
    const res = await request(signedIn()).get("/settings");
    config.hugo_host = host;
    expect(res.status).toBe(200);
    expect(res.text).toContain("<title>Settings · Note taker</title>");
    expect(res.text).toContain('value="content/notes"');
    expect(res.text).toContain('value="https://blog.example/notes/{yyyy}/{mm}/{dd}/{slug}/"');
    expect(res.text).toMatch(/value="toml" checked/);
    expect(res.text).toMatch(/<input type="hidden" name="_csrf" value="[\w-]{43}">/);
    expect(res.text).toContain('<a class="link-button" href="/settings">Settings</a>');
  });

  it("saves valid settings and says so", async () => {
    const res = await save(VALID);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/settings?saved");
    expect(updates).toEqual([
      ["1", "content/posts", "yaml", "https://blog.example/{yyyy}/{mm}/{dd}/{slug}/", "live", true],
    ]);

    const page = await request(signedIn()).get("/settings?saved");
    expect(page.text).toContain("Settings saved.");
  });

  it("saves an empty branch as the default branch and an empty template as no links", async () => {
    const res = await save({ ...VALID, url_template: "", branch: "", draft: undefined });
    expect(res.status).toBe(302);
    expect(updates).toEqual([["1", "content/posts", "yaml", "", null, false]]);
  });

  it("lets a user whose repo was removed still edit settings", async () => {
    settingsRow.repo_id = null;
    expect((await request(signedIn()).get("/settings")).status).toBe(200);
  });

  it.each([
    ["content_dir", "/content/notes", "must be relative"],
    ["content_dir", "content/../notes", "contain . or .. segments"],
    ["content_dir", "./notes", "contain . or .. segments"],
    ["content_dir", "content//notes", "separated by single slashes"],
    ["content_dir", "", "Enter a content folder"],
    ["front_matter", "json", "Choose TOML or YAML"],
    ["url_template", "http://blog.example/{slug}/", "must be an https URL"],
    ["url_template", "https://blog.example/{year}/{slug}/", "Unknown placeholder {year}"],
    ["url_template", "blog.example/{slug}", "must be a full URL"],
    ["branch", "feature..x", "valid branch name"],
    ["branch", "-x", "valid branch name"],
    ["branch", "has space", "valid branch name"],
    ["branch", "main.lock", "valid branch name"],
  ])("rejects %s %j, re-rendering the form and saving nothing", async (name, value, message) => {
    const res = await save({ ...VALID, [name]: value });
    expect(res.status).toBe(400);
    expect(res.text).toContain('role="alert"');
    expect(res.text).toContain(message);
    expect(res.text).toContain('action="/settings"');
    expect(updates).toEqual([]);
  });

  it("refuses a POST without the CSRF token and saves nothing", async () => {
    const agent = signedIn();
    await tokenFrom(agent);
    const res = await request(agent).post("/settings").type("form").send(VALID);
    expect(res.status).toBe(403);
    expect(res.text).toContain("Reload the page");
    expect(updates).toEqual([]);
  });
});

describe("/settings AI provider", () => {
  it("shows an empty, optional AI section with no saved key", async () => {
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toContain('action="/settings/ai"');
    expect(res.text).toContain('formaction="/settings/ai/test"');
    expect(res.text).not.toContain("Saved key");
    expect(res.text).not.toContain("ai_key_remove");
  });

  it("saves the base URL, model, description and key, storing the key encrypted", async () => {
    const res = await save({ ...AI, ai_key: KEY }, "/settings/ai");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/settings?saved");
    expect(aiUpdates).toEqual([["1", "https://llm.example/v1", "small-model", "Notes on APIs"]]);
    expect(secretRow.ciphertext.toString("utf8")).not.toContain(KEY);
    expect(await app.locals.secrets.decryptSecret("1", "ai_api_key", secretRow)).toBe(KEY);
  });

  it("masks the saved key as … plus its last 4 characters and never sends it back", async () => {
    configureAi();
    await storeKey();
    const res = await request(signedIn()).get("/settings");
    expect(res.text).toContain("Saved key: …1234");
    expect(res.text).not.toContain(KEY);
    expect(res.text).not.toContain(KEY.slice(0, -4));
    expect(res.text).toMatch(/<input id="ai_key" type="password" name="ai_key" value=""/);
    expect(res.text).toContain('name="ai_key_remove"');
    expect(res.text).toContain('value="small-model"');
  });

  it("keeps the saved key when the key field is empty, and removes it on request", async () => {
    await storeKey();
    const kept = secretRow;
    await save({ ...AI, ai_key: "" }, "/settings/ai");
    expect(secretRow).toBe(kept);

    await save({ ...AI, ai_key: "", ai_key_remove: "on" }, "/settings/ai");
    expect(secretRow).toBeNull();
    expect(aiUpdates).toHaveLength(2);
  });

  it("replaces the saved key with a new one", async () => {
    await storeKey();
    await save({ ...AI, ai_key: "sk-replacement-key-9876" }, "/settings/ai");
    expect(await app.locals.secrets.decryptSecret("1", "ai_api_key", secretRow)).toBe(
      "sk-replacement-key-9876",
    );
  });

  it("clears everything when the fields are emptied", async () => {
    await save({ ai_base_url: "", ai_model: "", blog_description: "" }, "/settings/ai");
    expect(aiUpdates).toEqual([["1", null, null, null]]);
  });

  it.each([
    ["ai_base_url", "http://llm.example/v1", "must be an https URL"],
    ["ai_base_url", "llm.example", "must be a full URL"],
    ["ai_base_url", "https://user:pw@llm.example/v1", "Leave credentials out"],
    ["ai_model", "", "Enter both a base URL and a model"],
    ["blog_description", "x".repeat(301), "under 300 characters"],
    ["ai_key", "has space", "can't contain spaces"],
  ])("rejects %s %j and saves nothing", async (name, value, message) => {
    const res = await save({ ...AI, ai_key: KEY, [name]: value }, "/settings/ai");
    expect(res.status).toBe(400);
    expect(res.text).toContain(message);
    expect(res.text).not.toContain(KEY);
    expect(aiUpdates).toEqual([]);
    expect(secretRow).toBeNull();
  });

  it("tests the typed settings with the saved key and reports success", async () => {
    await storeKey();
    const spy = vi.spyOn(ai, "testConnection").mockResolvedValue({ ok: true, message: "Hi." });
    const res = await save({ ...AI, ai_key: "" }, "/settings/ai/test");
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledWith({
      baseUrl: "https://llm.example/v1",
      model: "small-model",
      apiKey: KEY,
    });
    expect(res.text).toContain('<p class="muted" role="status">Hi.</p>');
    expect(res.text).toContain('value="small-model"');
    expect(aiUpdates).toEqual([]);
  });

  it("reports the provider's error, without echoing a typed key", async () => {
    vi.spyOn(ai, "testConnection").mockResolvedValue({ ok: false, message: "401 Bad key" });
    const res = await save({ ...AI, ai_key: "sk-typed-but-unsaved" }, "/settings/ai/test");
    expect(res.text).toContain("Connection failed: 401 Bad key");
    expect(res.text).not.toContain("sk-typed-but-unsaved");
    expect(secretRow).toBeNull();
  });
});

describe("composer and the AI provider", () => {
  async function compose(fields) {
    const agent = signedIn();
    const _csrf = await tokenFrom(agent);
    return request(agent)
      .post("/")
      .type("form")
      .send({ _csrf, source: "", ...fields });
  }

  it("asks for title and tags and calls no model when AI isn't set up", async () => {
    const spy = vi.spyOn(ai, "populateWithAI");
    const res = await compose({ note: "Hello", title: "", tags: "" });
    expect(res.status).toBe(200);
    expect(res.text).toContain("Enter a title and tags to publish.");
    expect(res.text).toContain('data-ai="off"');
    expect(spy).not.toHaveBeenCalled();
  });

  it("suggests with the user's provider, key and blog description when set up", async () => {
    configureAi();
    await storeKey();
    const spy = vi
      .spyOn(ai, "populateWithAI")
      .mockImplementation(async (data) => ({ ...data, title: "Hello", tags: "apis" }));
    const res = await compose({ note: "Hello", title: "", tags: "" });
    expect(res.text).toContain('value="Hello"');
    expect(res.text).toContain("Review the suggestions");
    expect(spy.mock.calls[0][1]).toEqual({
      baseUrl: "https://llm.example/v1",
      model: "small-model",
      blogDescription: "Notes on APIs",
      apiKey: KEY,
    });
  });

  it("shows the provider's error message when a suggestion fails", async () => {
    configureAi();
    vi.spyOn(ai, "populateWithAI").mockRejectedValue(new Error("429 Rate limited"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await compose({ note: "Hello", title: "", tags: "" });
    expect(res.text).toContain("Could not generate title/tags: 429 Rate limited");
  });
});
