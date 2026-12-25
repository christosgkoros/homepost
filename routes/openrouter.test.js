import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");

// The real app.js with Postgres stubbed for users (as in routes/mastodon.test.js), and the
// settings store, Mastodon store and OpenRouter client replaced on app.locals
const config = require("../config");
config.express_session_secret = "test-secret";
config.database_url = "postgres://test:test@127.0.0.1:1/unused"; //never connected: query is stubbed
//Bluesky off: with a key, /settings would query bluesky_connections, which isn't stubbed here
config.bluesky_oauth_private_key = "";
const { getPool } = require("../db/pool");
const { OpenRouterError, codeChallenge } = require("../util/openrouter");
const { LIMITS, limiters } = require("../util/rateLimit");
const { DEFAULT_MODEL } = require("../util/ai");
const app = require("../app");

const USER = { id: "1", github_user_id: "42", github_login: "mona", name: "Mona" };
const KEY = "sk-or-v1-secret-key";
const MODELS = [
  { id: "anthropic/claude-x", name: "Claude X" },
  { id: DEFAULT_MODEL, name: "GPT Luna" },
];
const CALLBACK = /^http:\/\/127\.0\.0\.1:\d+\/settings\/openrouter\/callback$/;

let session;
let storedKey;
let settings;
let client;
const realLocals = { ...app.locals };

beforeEach(async () => {
  await limiters.openrouter.resetKey(`user:${USER.id}`);
  vi.spyOn(getPool(config.database_url), "query").mockImplementation(async (sql) => {
    if (sql.includes("FROM users")) return { rows: [USER] };
    if (sql.includes("FROM bluesky_connections")) return { rows: [] }; //keyless loopback client
    throw new Error(`Unexpected query in test: ${sql}`);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  session = { passport: { user: USER.id }, save: (done) => done() };
  storedKey = null;
  settings = {
    get: vi.fn(async () => ({ installationId: "7", repoId: "8", repoFullName: "mona/blog" })),
    getOpenRouterKey: vi.fn(async () => storedKey),
    hasOpenRouterKey: vi.fn(async () => Boolean(storedKey)),
    saveOpenRouterKey: vi.fn(async () => {}),
    deleteOpenRouterKey: vi.fn(async () => {}),
    clearAiModel: vi.fn(async () => {}),
    saveAi: vi.fn(async () => {}),
  };
  client = {
    authorizeUrl: vi.fn(
      ({ callbackUrl, codeChallenge: challenge, state }) =>
        `https://openrouter.ai/auth?${new URLSearchParams({ callback_url: callbackUrl, code_challenge: challenge, code_challenge_method: "S256", state })}`,
    ),
    exchangeCode: vi.fn(async () => KEY),
    keyInfo: vi.fn(async () => ({ label: "Homepost", usage: 1.5, limit: null })),
    listModels: vi.fn(async () => MODELS),
  };
  app.locals.settings = settings;
  app.locals.mastodonStore = { getConnection: vi.fn(async () => null) };
  app.locals.openrouterClient = client;
});

afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(app.locals, realLocals);
});

// Every request shares one session, so the CSRF token and OAuth state carry over
function signedIn() {
  const outer = express();
  outer.use((req, res, next) => {
    req.session = session;
    next();
  });
  outer.use(app);
  return outer;
}

async function settingsPage(query = "") {
  const page = await request(signedIn()).get(`/settings${query}`);
  expect(page.status).toBe(200);
  return page.text;
}

async function csrf() {
  return (await settingsPage()).match(/name="_csrf" value="([\w-]+)"/)[1];
}

async function connect() {
  const _csrf = await csrf();
  return request(signedIn()).post("/settings/openrouter/connect").type("form").send({ _csrf });
}

const callback = (query) => request(signedIn()).get(`/settings/openrouter/callback?${query}`);

async function started() {
  await connect();
  return session.openrouterOAuth.state;
}

describe("the AI section of /settings", () => {
  it("explains billing and offers to connect when not connected", async () => {
    const html = await settingsPage();
    expect(html).toContain("billed to your OpenRouter credits");
    expect(html).toContain("BYOK");
    //a link to the disclosure screen, whose Continue is the POST
    expect(html).toContain('href="/settings/openrouter/connect">Connect OpenRouter</a>');
    expect(html).not.toContain('action="/settings/openrouter/connect"');
    expect(html).not.toContain("/settings/openrouter/disconnect");
    expect(client.keyInfo).not.toHaveBeenCalled();
  });

  it("shows the key's label and usage, and a disconnect that links to OpenRouter", async () => {
    storedKey = KEY;
    client.keyInfo.mockResolvedValue({ label: "Homepost", usage: 1.5, limit: 10 });
    const html = await settingsPage();
    expect(client.keyInfo).toHaveBeenCalledWith(KEY);
    expect(html).toContain("Connected to OpenRouter");
    expect(html).toContain("Connected to OpenRouter with the key <strong>Homepost</strong>.");
    expect(html).toContain("$1.50 of a $10.00 limit");
    expect(html).toContain('action="/settings/openrouter/disconnect"');
    expect(html).toContain("can only be revoked on OpenRouter");
    expect(html).toContain('href="https://openrouter.ai/settings/keys"');
    expect(html).not.toContain("Connect OpenRouter");
  });

  it("says plain Connected when the key check fails", async () => {
    storedKey = KEY;
    client.keyInfo.mockRejectedValue(new OpenRouterError("OpenRouter key check failed: HTTP 401"));
    const html = await settingsPage();
    expect(html).toContain("<p>Connected</p>");
    expect(html).not.toContain("Connected to OpenRouter");
    expect(html).toContain('action="/settings/openrouter/disconnect"');
  });

  it("never puts the key in the page", async () => {
    storedKey = KEY;
    client.keyInfo.mockResolvedValue({ label: KEY.slice(0, 12), usage: 0, limit: null });
    const html = await settingsPage();
    expect(html).not.toContain(KEY);
  });

  it.each([
    ["connected", 'role="status">OpenRouter connected.'],
    ["disconnected", "OpenRouter disconnected."],
    ["state", 'role="alert">OpenRouter wasn\'t connected'],
    ["failed", 'role="alert">Couldn\'t connect to OpenRouter'],
  ])("shows the outcome %s", async (outcome, text) => {
    expect(await settingsPage(`?openrouter=${outcome}`)).toContain(text);
  });

  it("ignores unknown outcomes", async () => {
    expect(await settingsPage("?openrouter=toString")).not.toContain('role="alert"');
  });
});

describe("GET /settings/openrouter/connect", () => {
  it("says what the key allows, who pays and when note text is sent", async () => {
    await csrf(); //the settings page creates the session's token
    const res = await request(signedIn()).get("/settings/openrouter/connect");
    expect(res.status).toBe(200);
    expect(res.text).toContain("which can call AI models on your OpenRouter account");
    expect(res.text).toContain("Suggestions are billed to your OpenRouter account");
    expect(res.text).toContain(
      "Your note's text is sent to the model you choose only when you ask for suggestions.",
    );
    expect(res.text).toContain(
      'href="https://github.com/christosgkoros/homepost/blob/main/SECURITY.md"',
    );
    expect(res.text).toContain('<a class="button" href="/settings#ai">Cancel</a>');
    expect(session.openrouterOAuth).toBeUndefined();
    expect(client.authorizeUrl).not.toHaveBeenCalled();
  });

  it("continues through the CSRF-protected POST", async () => {
    await csrf();
    const html = (await request(signedIn()).get("/settings/openrouter/connect")).text;
    const form = html.match(
      /<form action="\/settings\/openrouter\/connect" method="POST">.*?<\/form>/,
    );
    expect(form).not.toBeNull();
    const _csrf = form[0].match(/name="_csrf" value="([^"]*)"/)[1];
    expect(_csrf).toBe(session.csrfToken);

    const res = await request(signedIn())
      .post("/settings/openrouter/connect")
      .type("form")
      .send({ _csrf });
    expect(res.headers.location).toMatch(/^https:\/\/openrouter\.ai\/auth\?/);
  });
});

describe("POST /settings/openrouter/connect", () => {
  it("keeps a one-time state and PKCE verifier, then redirects to OpenRouter", async () => {
    const res = await connect();
    expect(res.status).toBe(302);
    const { state, codeVerifier } = session.openrouterOAuth;
    expect(state).toMatch(/^[\w-]{43}$/);
    expect(codeVerifier).toMatch(/^[\w-]{43}$/);
    const location = new URL(res.headers.location);
    expect(location.origin + location.pathname).toBe("https://openrouter.ai/auth");
    expect(location.searchParams.get("state")).toBe(state);
    expect(location.searchParams.get("callback_url")).toMatch(CALLBACK);
    expect(location.searchParams.get("code_challenge")).toBe(codeChallenge(codeVerifier));
  });

  it("refuses a POST without the CSRF token", async () => {
    await csrf();
    const res = await request(signedIn()).post("/settings/openrouter/connect").type("form");
    expect(res.status).toBe(403);
    expect(client.authorizeUrl).not.toHaveBeenCalled();
    expect(session.openrouterOAuth).toBeUndefined();
  });
});

describe("GET /settings/openrouter/callback", () => {
  it("exchanges the code, checks the key and stores it", async () => {
    const state = await started();
    const { codeVerifier } = session.openrouterOAuth;
    const res = await callback(`code=the-code&state=${state}`);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/settings?openrouter=connected");
    expect(client.exchangeCode).toHaveBeenCalledWith({ code: "the-code", codeVerifier });
    expect(client.keyInfo).toHaveBeenCalledWith(KEY);
    expect(settings.saveOpenRouterKey).toHaveBeenCalledWith("1", KEY);
    expect(session.openrouterOAuth).toBeUndefined();
    expect(JSON.stringify(session)).not.toContain(KEY);
  });

  it("uses each state once: a repeated callback gets the first outcome and does nothing", async () => {
    const state = await started();
    await callback(`code=the-code&state=${state}`);
    const again = await callback(`code=the-code&state=${state}`);
    expect(again.headers.location).toBe("/settings?openrouter=connected");
    expect(settings.saveOpenRouterKey).toHaveBeenCalledTimes(1);
    const other = await callback("code=the-code&state=someone-elses");
    expect(other.headers.location).toBe("/settings?openrouter=state");
  });

  it.each([
    ["a wrong state", "code=the-code&state=wrong"],
    ["no state (as on denial)", "code=the-code"],
    ["neither code nor state", ""],
  ])("rejects %s and stores nothing", async (_, query) => {
    await started();
    const res = await callback(query);
    expect(res.headers.location).toBe("/settings?openrouter=state");
    expect(client.exchangeCode).not.toHaveBeenCalled();
    expect(settings.saveOpenRouterKey).not.toHaveBeenCalled();
    expect(session.openrouterOAuth).toBeUndefined();
  });

  it("rejects a callback that was never started", async () => {
    const res = await callback("code=the-code&state=anything");
    expect(res.headers.location).toBe("/settings?openrouter=state");
    expect(settings.saveOpenRouterKey).not.toHaveBeenCalled();
  });

  it("rejects a missing code and stores nothing", async () => {
    const state = await started();
    const res = await callback(`state=${state}`);
    expect(res.headers.location).toBe("/settings?openrouter=failed");
    expect(client.exchangeCode).not.toHaveBeenCalled();
    expect(settings.saveOpenRouterKey).not.toHaveBeenCalled();
  });

  it("reports a failed exchange and stores nothing", async () => {
    const state = await started();
    client.exchangeCode.mockRejectedValue(
      new OpenRouterError("OpenRouter code exchange failed: HTTP 403", { status: 403 }),
    );
    const res = await callback(`code=the-code&state=${state}`);
    expect(res.headers.location).toBe("/settings?openrouter=failed");
    expect(settings.saveOpenRouterKey).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("HTTP 403"));
  });

  it("stores nothing when the new key doesn't work", async () => {
    const state = await started();
    client.keyInfo.mockRejectedValue(new OpenRouterError("OpenRouter key check failed: HTTP 401"));
    const res = await callback(`code=the-code&state=${state}`);
    expect(res.headers.location).toBe("/settings?openrouter=failed");
    expect(settings.saveOpenRouterKey).not.toHaveBeenCalled();
  });

  it("never logs the key", async () => {
    const state = await started();
    settings.saveOpenRouterKey.mockRejectedValue(new Error("database down"));
    const res = await callback(`code=the-code&state=${state}`);
    expect(res.headers.location).toBe("/settings?openrouter=failed");
    const logged = JSON.stringify([console.error.mock.calls, console.log.mock.calls]);
    expect(logged).not.toContain(KEY);
  });
});

describe("POST /settings/openrouter/disconnect", () => {
  beforeEach(() => {
    storedKey = KEY;
  });

  it("deletes the stored key and the chosen model", async () => {
    const _csrf = await csrf();
    const res = await request(signedIn())
      .post("/settings/openrouter/disconnect")
      .type("form")
      .send({ _csrf });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/settings?openrouter=disconnected");
    expect(settings.deleteOpenRouterKey).toHaveBeenCalledWith("1");
    expect(settings.clearAiModel).toHaveBeenCalledWith("1");
  });

  it("refuses a POST without the CSRF token", async () => {
    await csrf();
    const res = await request(signedIn()).post("/settings/openrouter/disconnect").type("form");
    expect(res.status).toBe(403);
    expect(settings.deleteOpenRouterKey).not.toHaveBeenCalled();
    expect(settings.clearAiModel).not.toHaveBeenCalled();
  });
});

describe("the model and blog description form", () => {
  beforeEach(() => {
    storedKey = KEY;
  });

  it("isn't shown when OpenRouter isn't connected", async () => {
    storedKey = null;
    const html = await settingsPage();
    expect(html).not.toContain('action="/settings/openrouter/ai"');
    expect(client.listModels).not.toHaveBeenCalled();
  });

  it("lists the models with the default preselected, and the description field", async () => {
    const html = await settingsPage();
    expect(html).toContain('<form action="/settings/openrouter/ai" method="POST">');
    expect(html).toContain('<option value="anthropic/claude-x">Claude X</option>');
    expect(html).toContain(`<option value="${DEFAULT_MODEL}" selected>GPT Luna</option>`);
    expect(html).toMatch(/<textarea id="blog_description" name="blog_description" maxlength="300"/);
  });

  it("preselects the saved model and shows the saved description", async () => {
    settings.get.mockResolvedValue({
      installationId: "7",
      aiModel: "anthropic/claude-x",
      blogDescription: "gardening & bees",
    });
    const html = await settingsPage();
    expect(html).toContain('<option value="anthropic/claude-x" selected>Claude X</option>');
    expect(html).toContain(`<option value="${DEFAULT_MODEL}">GPT Luna</option>`);
    expect(html).toContain("gardening &amp; bees</textarea>");
  });

  it("shows only the current model and an error when the list can't be loaded", async () => {
    client.listModels.mockRejectedValue(
      new OpenRouterError("OpenRouter model list failed: HTTP 502"),
    );
    const html = await settingsPage();
    expect(html).toContain(`<option value="${DEFAULT_MODEL}" selected>${DEFAULT_MODEL}</option>`);
    expect(html).not.toContain("Claude X");
    expect(html).toContain("Couldn't load OpenRouter's models");
  });

  async function save(body) {
    const _csrf = await csrf();
    return request(signedIn())
      .post("/settings/openrouter/ai")
      .type("form")
      .send({ _csrf, ...body });
  }

  it("saves a model from the list and a description", async () => {
    const res = await save({ ai_model: "anthropic/claude-x", blog_description: "  bees  " });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/settings?openrouter=saved");
    expect(settings.saveAi).toHaveBeenCalledWith("1", {
      aiModel: "anthropic/claude-x",
      blogDescription: "bees",
    });
    expect(await settingsPage("?openrouter=saved")).toContain('role="status">AI settings saved.');
  });

  it("stores the default model as NULL", async () => {
    settings.get.mockResolvedValue({ installationId: "7", aiModel: "anthropic/claude-x" });
    await save({ ai_model: DEFAULT_MODEL, blog_description: "" });
    expect(settings.saveAi).toHaveBeenCalledWith("1", { aiModel: null, blogDescription: "" });
  });

  it("accepts a description of exactly 300 characters", async () => {
    const res = await save({ ai_model: DEFAULT_MODEL, blog_description: "a".repeat(300) });
    expect(res.headers.location).toBe("/settings?openrouter=saved");
  });

  it("rejects a model that isn't in the list", async () => {
    const res = await save({ ai_model: "evil/model", blog_description: "bees" });
    expect(res.headers.location).toBe("/settings?openrouter=model");
    expect(settings.saveAi).not.toHaveBeenCalled();
    expect(await settingsPage("?openrouter=model")).toContain(
      'role="alert">Choose a model from the list.',
    );
  });

  it("rejects a description that's too long", async () => {
    const res = await save({ ai_model: "anthropic/claude-x", blog_description: "a".repeat(301) });
    expect(res.headers.location).toBe("/settings?openrouter=description");
    expect(settings.saveAi).not.toHaveBeenCalled();
    expect(await settingsPage("?openrouter=description")).toContain("300 characters or fewer");
  });

  it("keeps the current model and shows an error when the list can't be loaded", async () => {
    client.listModels.mockRejectedValue(
      new OpenRouterError("OpenRouter model list failed: HTTP 502"),
    );
    const res = await save({ ai_model: "anthropic/claude-x", blog_description: "bees" });
    expect(res.headers.location).toBe("/settings?openrouter=models");
    expect(settings.saveAi).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("HTTP 502"));
    expect(await settingsPage("?openrouter=models")).toContain(
      "role=\"alert\">Couldn't load OpenRouter's models, so the model wasn't changed",
    );
  });

  it("saves a description with the current model without needing the list", async () => {
    client.listModels.mockRejectedValue(
      new OpenRouterError("OpenRouter model list failed: HTTP 502"),
    );
    const res = await save({ ai_model: DEFAULT_MODEL, blog_description: "bees" });
    expect(res.headers.location).toBe("/settings?openrouter=saved");
    expect(settings.saveAi).toHaveBeenCalledWith("1", { aiModel: null, blogDescription: "bees" });
  });

  it("saves nothing when OpenRouter isn't connected", async () => {
    storedKey = null;
    const res = await save({ ai_model: "anthropic/claude-x", blog_description: "bees" });
    expect(res.headers.location).toBe("/settings#ai");
    expect(settings.saveAi).not.toHaveBeenCalled();
  });

  it("refuses a POST without the CSRF token", async () => {
    await csrf();
    const res = await request(signedIn())
      .post("/settings/openrouter/ai")
      .type("form")
      .send({ ai_model: "anthropic/claude-x", blog_description: "bees" });
    expect(res.status).toBe(403);
    expect(settings.saveAi).not.toHaveBeenCalled();
  });
});

describe("rate limiting", () => {
  it("limits each user's OpenRouter requests", async () => {
    for (let i = 0; i < LIMITS.openrouter.limit; i++) {
      expect((await callback("state=x")).status).toBe(302);
    }
    const res = await callback("state=x");
    expect(res.status).toBe(429);
  });
});

describe("signed out", () => {
  it("sends the callback to sign in", async () => {
    const res = await request(app).get("/settings/openrouter/callback?code=x&state=y");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");
  });
});
