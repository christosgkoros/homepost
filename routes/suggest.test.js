import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const ai = require("../util/ai");
const indexRouter = require("./index");
const { rateLimit } = require("express-rate-limit");
const { csrfProtection } = require("../util/csrf");
const { multipartForm } = require("../util/multipart");

const TOKEN = "t".repeat(43);
let row;
let settings;
let userCount = 0;

beforeEach(() => {
  row = {
    installationId: "1",
    repoId: "2",
    repoFullName: "mona/blog",
    contentDir: "content/notes",
    aiModel: "anthropic/claude-x",
    blogDescription: "bees",
  };
  settings = {
    get: async () => row,
    hasOpenRouterKey: vi.fn(async () => true),
    getOpenRouterKey: vi.fn(async () => "sk-or-user"),
    markOpenRouterUsed: vi.fn(async () => {}),
  };
});

afterEach(() => vi.restoreAllMocks());

// The real router behind the app's body parsers and CSRF check, with stubbed settings and a
// session that holds TOKEN. A fresh user each time, so rate limits never bite.
function buildApp({ signedIn = true } = {}) {
  const app = express();
  app.set("views", path.join(import.meta.dirname, "..", "views"));
  app.set("view engine", "pug");
  app.locals.settings = settings;
  app.locals.mastodonStore = { getConnection: async () => null };
  app.use(rateLimit({ windowMs: 60_000, limit: 10_000 }));
  const id = `suggest-${userCount++}`;
  app.use((req, res, next) => {
    req.session = { csrfToken: TOKEN };
    if (signedIn) req.user = { id, login: "mona" };
    req.isAuthenticated = () => signedIn;
    next();
  });
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.post("/", multipartForm);
  app.use(csrfProtection);
  app.use("/", indexRouter);
  return app;
}

function suggest(body = {}, { app = buildApp(), token = TOKEN } = {}) {
  const req = request(app).post("/suggest");
  if (token) req.set("X-CSRF-Token", token);
  return req.send({ note: "A note", title: "", tags: "", ...body });
}

function fakeSuggestion() {
  return vi
    .spyOn(ai, "populateWithAI")
    .mockImplementation(async (data) => ({ ...data, title: "Suggested", tags: "ai bees" }));
}

describe("POST /suggest", () => {
  it("returns the suggested title and tags as JSON, with the user's key, model and description", async () => {
    const spy = fakeSuggestion();
    const res = await suggest();
    expect(res.status).toBe(200);
    expect(res.type).toBe("application/json");
    expect(res.body).toEqual({ title: "Suggested", tags: "ai bees" });
    expect(spy.mock.calls[0][0]).toMatchObject({ note: "A note", title: "", tags: "" });
    expect(spy.mock.calls[0][1]).toEqual({
      apiKey: "sk-or-user",
      model: "anthropic/claude-x",
      blogDescription: "bees",
    });
    expect(settings.markOpenRouterUsed).toHaveBeenCalledTimes(1);
  });

  it("takes a urlencoded form with the token in the body too", async () => {
    fakeSuggestion();
    const res = await request(buildApp())
      .post("/suggest")
      .type("form")
      .send({ _csrf: TOKEN, note: "A note", title: "", tags: "" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ title: "Suggested", tags: "ai bees" });
  });

  it("leaves a filled-in title or tags as they are", async () => {
    // The real populateWithAI keeps what the user typed; the stub mirrors it
    vi.spyOn(ai, "populateWithAI").mockImplementation(async (data) => ({
      ...data,
      tags: data.tags || "ai",
    }));
    const res = await suggest({ title: "Mine" });
    expect(res.body).toEqual({ title: "Mine", tags: "ai" });
  });

  it("calls no model when both are filled in", async () => {
    const spy = fakeSuggestion();
    const res = await suggest({ title: "Mine", tags: "a b" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ title: "Mine", tags: "a b" });
    expect(spy).not.toHaveBeenCalled();
    expect(settings.getOpenRouterKey).not.toHaveBeenCalled();
  });

  it("refuses an empty body with 400", async () => {
    const spy = fakeSuggestion();
    const res = await suggest({ note: "" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "Write the body first." });
    expect(spy).not.toHaveBeenCalled();
  });

  it("asks to connect OpenRouter without AI, and decrypts no key", async () => {
    settings.hasOpenRouterKey.mockResolvedValue(false);
    const spy = fakeSuggestion();
    const res = await suggest();
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: "Connect OpenRouter in Settings to get suggestions" });
    expect(spy).not.toHaveBeenCalled();
    expect(settings.getOpenRouterKey).not.toHaveBeenCalled();
  });

  it("returns 502 with only the provider's message when the AI call fails", async () => {
    const error = Object.assign(new Error("Incorrect API key provided"), {
      response: { body: "secret response body" },
    });
    vi.spyOn(ai, "populateWithAI").mockRejectedValue(error);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await suggest();
    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      error: "Could not generate title/tags: Incorrect API key provided",
    });
    expect(res.text).not.toContain("secret response body");
    expect(res.text).not.toContain("sk-or-user");
    expect(log).toHaveBeenCalledWith("AI suggestion failed: Incorrect API key provided");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret response body");
    expect(settings.markOpenRouterUsed).not.toHaveBeenCalled();
  });

  it("refuses a request without the CSRF token", async () => {
    const spy = fakeSuggestion();
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await suggest({}, { token: null })).status).toBe(403);
    expect((await suggest({}, { token: "x".repeat(43) })).status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
  });

  it("sends a signed-out visitor to sign in", async () => {
    const spy = fakeSuggestion();
    const res = await suggest({}, { app: buildApp({ signedIn: false }) });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");
    expect(spy).not.toHaveBeenCalled();
  });

  it("refuses a multipart request without reading its files", async () => {
    const spy = fakeSuggestion();
    const res = await request(buildApp())
      .post("/suggest")
      .set("X-CSRF-Token", TOKEN)
      .field("note", "A note")
      .attach("photo_1", Buffer.from([0xff, 0xd8, 0xff, 0xd9]), "a.jpg");
    expect(res.status).toBe(415);
    expect(res.body.error).toMatch(/without photos/);
    expect(spy).not.toHaveBeenCalled();
    expect(settings.getOpenRouterKey).not.toHaveBeenCalled();
  });

  it("sends the model the body without its photo references", async () => {
    const real = ai.populateWithAI;
    const prompts = [];
    const fetch = async (url, init) => {
      prompts.push(JSON.parse(init.body).messages[0].content);
      const content = JSON.stringify({ title: "Beach", tags: ["sea"] });
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
        headers: { "content-type": "application/json" },
      });
    };
    vi.spyOn(ai, "populateWithAI").mockImplementation((data, user) => real(data, user, { fetch }));
    const note = "![The sea](photo:1)\n\nBeach day.\n\n![](photo:2)";
    const res = await suggest({ note });
    expect(res.body).toEqual({ title: "Beach", tags: "sea" });
    expect(prompts[0]).toContain("Beach day.");
    expect(prompts[0]).not.toContain("photo:");
    expect(prompts[0]).not.toContain("The sea");
  });
});
