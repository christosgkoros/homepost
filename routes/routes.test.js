import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const indexRouter = require("./index");
const { createAuthRouter } = require("./auth");

const authRouter = createAuthRouter({
  config: { github_app_client_id: "test-client-id", github_allowed_logins: [] },
  users: {},
});
const { LIMITS, MESSAGE } = require("../util/rateLimit");

// The real routers behind a stand-in for Passport; x-test-user signs the request in
function buildApp() {
  const app = express();
  app.set("trust proxy", 1);
  app.set("views", path.join(import.meta.dirname, "..", "views"));
  app.set("view engine", "pug");
  app.locals.settings = { get: async () => ({ installationId: "1", repoId: "2" }) };
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    const id = req.get("x-test-user");
    req.user = id ? { id, email: `${id}@example.com` } : undefined;
    req.isAuthenticated = () => Boolean(id);
    req.session = { save: (done) => done() };
    next();
  });
  app.use("/", indexRouter);
  app.use("/auth", authRouter);
  return app;
}

const app = buildApp();

async function hit(times, send) {
  const statuses = [];
  for (let i = 0; i < times; i++) {
    statuses.push((await send()).status);
  }
  return statuses;
}

function expect429(res) {
  expect(res.status).toBe(429);
  expect(res.type).toBe("text/html");
  expect(res.text).toContain("Slow down");
  expect(res.text).toContain(MESSAGE);
  expect(res.text).toContain("<title>Note taker</title>"); //the normal layout
}

describe("rate limits", () => {
  it("limits /login per IP", async () => {
    const ip = "198.51.100.1";
    const statuses = await hit(LIMITS.signIn.limit, () =>
      request(app).get("/login").set("X-Forwarded-For", ip),
    );
    expect(statuses.every((status) => status === 200)).toBe(true);

    expect429(await request(app).get("/login").set("X-Forwarded-For", ip));
    // Another client is not affected
    expect((await request(app).get("/login").set("X-Forwarded-For", "198.51.100.2")).status).toBe(
      200,
    );
  });

  it("limits /auth/* per IP", async () => {
    const ip = "198.51.100.3";
    const statuses = await hit(LIMITS.signIn.limit, () =>
      request(app).get("/auth/github").set("X-Forwarded-For", ip),
    );
    expect(statuses.every((status) => status === 302)).toBe(true); //off to GitHub

    expect429(await request(app).get("/auth/github").set("X-Forwarded-For", ip));
    expect429(await request(app).post("/auth/logout").set("X-Forwarded-For", ip));
  });

  it("limits GET / per IP", async () => {
    const ip = "198.51.100.4";
    const statuses = await hit(LIMITS.pages.limit, () =>
      request(app).get("/").set("X-Forwarded-For", ip).set("x-test-user", "u1"),
    );
    expect(statuses.every((status) => status === 200)).toBe(true);

    expect429(await request(app).get("/").set("X-Forwarded-For", ip).set("x-test-user", "u1"));
  });

  it("limits POST / per signed-in user, whatever their IP", async () => {
    let n = 0;
    const postAs = (user) =>
      request(app)
        .post("/")
        .set("X-Forwarded-For", `203.0.113.${n++ % 250}`)
        .set("x-test-user", user)
        .type("form")
        .send({ note: "" }); //renders the empty composer, no AI call or commit

    const statuses = await hit(LIMITS.publish.limit, () => postAs("alice"));
    expect(statuses.every((status) => status === 200)).toBe(true);

    expect429(await postAs("alice"));
    // Another user still gets through
    expect((await postAs("bob")).status).toBe(200);
  });

  it("does not count signed-out POST / against a user", async () => {
    const res = await request(app).post("/").set("X-Forwarded-For", "198.51.100.5");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");
  });
});

describe("POST / publishing", () => {
  const github = require("../util/github");
  const social = require("../util/social");
  const publish = (user) =>
    request(app)
      .post("/")
      .set("x-test-user", user)
      .type("form")
      .send({ title: "Hello world", note: "A note", tags: "a", source: "" });

  beforeEach(() => {
    app.locals.githubApp = { repoToken: async () => "ghs_repo-token" };
    vi.spyOn(github, "commitFile").mockResolvedValue({});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete app.locals.githubApp;
  });

  it("waits for every network and lists each result", async () => {
    vi.spyOn(social, "configuredTargets").mockReturnValue([
      { network: "Mastodon", post: async () => "https://mastodon.example/@me/1" },
      {
        network: "Other",
        post: async () => {
          throw new social.PostError("HTTP 503");
        },
      },
    ]);

    const res = await publish("publisher-1");

    expect(res.status).toBe(200);
    expect(res.text).toContain("<h1>Published</h1>");
    expect(res.text).toContain("Posted to Mastodon");
    expect(res.text).toContain('href="https://mastodon.example/@me/1"');
    expect(res.text).toContain("Couldn't post to Other: HTTP 503");
  });

  it("lists no networks when none is configured", async () => {
    vi.spyOn(social, "configuredTargets").mockReturnValue([]);

    const res = await publish("publisher-2");

    expect(res.status).toBe(200);
    expect(res.text).toContain("Committed to the blog repository");
    expect(res.text).not.toContain("Posted to");
    expect(res.text).not.toContain("post to");
  });
});
