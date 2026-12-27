import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const session = require("express-session");
const request = require("supertest");
const { Passport } = require("passport");
const { configurePassport } = require("../auth/passport");
const { sessionOptions } = require("../auth/session");
const { createAuthRouter } = require("./auth");
const indexRouter = require("./index");
const { SHARE_MAX } = require("../util/share");

const TOKEN = "ghu_secret-user-token";

afterEach(() => vi.restoreAllMocks());

// One user, octocat, as db/users.js would return it
function oneUser() {
  const user = { id: "1", githubUserId: "42", login: "octocat", name: "Mona", avatarUrl: null };
  return {
    upsertFromGitHub: async () => ({ ...user }),
    findById: async (id) => (id === user.id ? { ...user } : null),
    isSuspended: async () => false,
  };
}

// GitHub's token endpoint and /user
const mockGitHub = () =>
  vi.fn(async (url) => {
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: TOKEN, token_type: "bearer" });
    }
    if (url === "https://api.github.com/user") {
      return Response.json({ id: 42, login: "octocat", name: "Mona", avatar_url: null });
    }
    throw new Error(`unexpected fetch ${url}`);
  });

// The real session, sign-in and index routes, with stubbed stores. row is the user's settings.
function buildApp({
  row = { installationId: "1", repoId: "2", repoFullName: "a/b", contentDir: "c" },
} = {}) {
  const store = new session.MemoryStore();
  const users = oneUser();
  const passport = configurePassport(new Passport(), users);
  const app = express();
  app.set("views", path.join(import.meta.dirname, "..", "views"));
  app.set("view engine", "pug");
  app.locals.settings = { get: async () => row, hasOpenRouterKey: async () => false };
  app.locals.mastodonStore = { getConnection: async () => null };
  app.locals.githubApp = { repoIsPublic: async () => false };
  app.use(session(sessionOptions({ secret: "test", store, production: false })));
  app.use(passport.initialize());
  app.use(passport.session());
  const config = {
    github_app_client_id: "id",
    github_app_client_secret: "secret",
    github_allowed_logins: [],
  };
  app.use("/", indexRouter);
  app.use("/auth", createAuthRouter({ config, users, fetch: mockGitHub() }));
  return { app, store };
}

async function signIn(agent) {
  const start = await agent.get("/auth/github");
  const state = new URL(start.headers.location).searchParams.get("state");
  return agent.get(`/auth/github/callback?code=good-code&state=${state}`);
}

const noteIn = (html) => html.match(/<textarea[^>]*id="note"[^>]*>([^<]*)<\/textarea>/)?.[1];

describe("GET /share", () => {
  it("opens the composer with the shared text and url, and an empty title", async () => {
    const agent = request.agent(buildApp().app);
    await signIn(agent);
    const res = await agent
      .get("/share")
      .query({ title: "A page", text: "Worth a read", url: "https://example.com/a" });
    expect(res.status).toBe(200);
    expect(noteIn(res.text)).toBe("Worth a read\nhttps://example.com/a");
    expect(res.text).toMatch(/<input id="title"[^>]*name="title"/);
    expect(res.text).not.toContain('value="A page"');
  });

  it("uses the title when nothing else was shared", async () => {
    const agent = request.agent(buildApp().app);
    await signIn(agent);
    const res = await agent.get("/share?title=A%20page");
    expect(noteIn(res.text)).toBe("A page");
  });

  it("ignores arrays and objects, and truncates oversized values, without an error", async () => {
    const agent = request.agent(buildApp().app);
    await signIn(agent);
    const odd = await agent.get("/share?text=a&text=b&url[x]=y&title[]=t");
    expect(odd.status).toBe(200);
    expect(noteIn(odd.text)).toBe("");
    const long = await agent.get(`/share?text=${"x".repeat(SHARE_MAX + 500)}`);
    expect(long.status).toBe(200);
    expect(noteIn(long.text)).toHaveLength(SHARE_MAX);
  });

  it("sends someone without a repo to setup", async () => {
    const agent = request.agent(buildApp({ row: null }).app);
    await signIn(agent);
    const res = await agent.get("/share?text=hi");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/setup");
  });

  it("keeps the shared note through sign-in, once", async () => {
    const { app, store } = buildApp();
    const agent = request.agent(app);
    const shared = await agent.get("/share?text=Worth%20a%20read&url=https://example.com/a");
    expect(shared.status).toBe(302);
    expect(shared.headers.location).toBe("/login");

    const callback = await signIn(agent);
    expect(callback.headers.location).toBe("/share");
    const sessions = Object.values(store.sessions).map((s) => JSON.parse(s));
    expect(sessions.find((s) => s.passport)).toMatchObject({
      sharedNote: "Worth a read\nhttps://example.com/a",
    });

    const composer = await agent.get("/share");
    expect(composer.status).toBe(200);
    expect(noteIn(composer.text)).toBe("Worth a read\nhttps://example.com/a");
    // Used once: the next visit starts empty
    expect(noteIn((await agent.get("/share")).text)).toBe("");
  });

  it("signs in to the empty composer when nothing was shared", async () => {
    const { app, store } = buildApp();
    const agent = request.agent(app);
    const res = await agent.get("/share");
    expect(res.headers.location).toBe("/login");
    expect(JSON.stringify(store.sessions)).not.toContain("sharedNote");
    expect((await signIn(agent)).headers.location).toBe("/");
  });
});

describe("GET /?share=reopen", () => {
  it("asks to share again after a share POST reached the server", async () => {
    const agent = request.agent(buildApp().app);
    await signIn(agent);
    const res = await agent.get("/?share=reopen");
    expect(res.status).toBe(200);
    expect(res.text).toContain("data-share-again");
    expect(res.text).toContain("share it again");
    expect((await agent.get("/")).text).not.toContain("data-share-again");
  });
});
