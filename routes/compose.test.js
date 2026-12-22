import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const config = require("../config");
const ai = require("../util/ai");
const indexRouter = require("./index");

const ENV_KEYS = ["openai_token", "ai_gateway_url", "ai_gateway_key"];
let savedEnv;
let row;
let getSecret;
let userCount = 0;

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, config[key]]));
  for (const key of ENV_KEYS) config[key] = undefined; //no env fallback unless a test sets one
  row = { installationId: "1", repoId: "2", repoFullName: "mona/blog" };
  getSecret = vi.fn(async () => "sk-user-key");
});

afterEach(() => {
  Object.assign(config, savedEnv);
  vi.restoreAllMocks();
});

// The real router with stubbed settings, signed in as a fresh user (so rate limits never bite)
function buildApp() {
  const app = express();
  app.set("views", path.join(import.meta.dirname, "..", "views"));
  app.set("view engine", "pug");
  app.locals.settings = { get: async () => row, getSecret };
  app.use(express.urlencoded({ extended: false }));
  const id = `compose-${userCount++}`;
  app.use((req, res, next) => {
    req.user = { id, login: "mona" };
    req.isAuthenticated = () => true;
    next();
  });
  app.use("/", indexRouter);
  return app;
}

function suggest() {
  return request(buildApp())
    .post("/")
    .type("form")
    .send({ note: "A note", title: "", tags: "", source: "" });
}

function fakeSuggestion() {
  return vi
    .spyOn(ai, "populateWithAI")
    .mockImplementation(async (data) => ({ ...data, title: "Suggested", tags: "ai" }));
}

describe("composer without AI", () => {
  it("requires a title and tags and offers Publish", async () => {
    const res = await request(buildApp()).get("/");
    expect(res.status).toBe(200);
    expect(res.text).toContain('data-ai="off"');
    expect(res.text).toMatch(/name="title" value=""[^>]*required/);
    expect(res.text).toContain(">Publish</span>");
  });

  it("re-renders with 'Enter a title and tags' and calls no model", async () => {
    const spy = fakeSuggestion();
    const res = await suggest();
    expect(res.status).toBe(200);
    expect(res.text).toContain("Enter a title and tags");
    expect(res.text).toContain("A note</textarea>");
    expect(spy).not.toHaveBeenCalled();
    expect(getSecret).not.toHaveBeenCalled();
  });
});

describe("composer with AI", () => {
  it("suggests with the user's provider and decrypted key", async () => {
    row = { ...row, aiBaseUrl: "https://llm.example/v1", aiModel: "m", blogDescription: "d" };
    config.openai_token = "sk-env"; //the user's settings win over the env fallback
    const spy = fakeSuggestion();
    const page = await request(buildApp()).get("/");
    expect(page.text).toContain('data-ai="on"');
    expect(page.text).toContain("Suggest title &amp; tags");

    const res = await suggest();
    expect(res.text).toContain('value="Suggested"');
    expect(getSecret).toHaveBeenCalledWith(expect.any(String), "ai_key");
    expect(spy.mock.calls[0][1]).toEqual({
      baseUrl: "https://llm.example/v1",
      model: "m",
      blogDescription: "d",
      apiKey: "sk-user-key",
    });
  });

  it("falls back to the env configuration when the user has no provider", async () => {
    config.openai_token = "sk-env";
    const spy = fakeSuggestion();
    const res = await suggest();
    expect(res.text).toContain('value="Suggested"');
    expect(getSecret).not.toHaveBeenCalled();
    expect(spy.mock.calls[0][1]).toMatchObject({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-env",
    });
  });

  it("shows the provider's error without the full response", async () => {
    row = { ...row, aiBaseUrl: "https://llm.example/v1", aiModel: "m" };
    vi.spyOn(ai, "populateWithAI").mockRejectedValue(new Error("Incorrect API key provided"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await suggest();
    expect(res.text).toContain("Could not generate title/tags: Incorrect API key provided");
  });
});
