import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const session = require("express-session");
const request = require("supertest");
const { Passport } = require("passport");
const { configurePassport } = require("../auth/passport");
const { sessionOptions } = require("../auth/session");
const { createAuthRouter } = require("./auth");

const TOKEN = "ghu_secret-user-token";

// An in-memory stand-in for db/users.js
function memoryUsers() {
  const rows = [];
  return {
    rows,
    async upsertFromGitHub(profile) {
      let user = rows.find((row) => row.githubUserId === String(profile.githubUserId));
      if (user) {
        Object.assign(user, {
          login: profile.login,
          name: profile.name,
          avatarUrl: profile.avatarUrl,
        });
      } else {
        user = {
          id: String(rows.length + 1),
          ...profile,
          githubUserId: String(profile.githubUserId),
        };
        rows.push(user);
      }
      return { ...user };
    },
    async findById(id) {
      const user = rows.find((row) => row.id === String(id));
      return user ? { ...user } : null;
    },
    async isSuspended() {
      return false;
    },
  };
}

// Mocks GitHub's token endpoint and /user
function mockGitHub(
  profile = { id: 42, login: "octocat", name: "Mona", avatar_url: "https://a/x.png" },
) {
  return vi.fn(async (url, options) => {
    if (url === "https://github.com/login/oauth/access_token") {
      const body = JSON.parse(options.body);
      if (body.code !== "good-code" || body.client_secret !== "client-secret") {
        return Response.json({ error: "bad_verification_code" });
      }
      return Response.json({ access_token: TOKEN, token_type: "bearer" });
    }
    if (url === "https://api.github.com/user") {
      if (options.headers.Authorization !== `Bearer ${TOKEN}`) {
        return new Response("", { status: 401 });
      }
      return Response.json(profile);
    }
    throw new Error(`unexpected fetch ${url}`);
  });
}

function buildApp({ fetch, users = memoryUsers(), allowed = [], extraConfig = {} }) {
  const store = new session.MemoryStore();
  const passport = configurePassport(new Passport(), users);
  const app = express();
  // The app's own session options; over supertest's plain http "auto" leaves out Secure
  app.use(session(sessionOptions({ secret: "test", store, production: false })));
  app.use(passport.initialize());
  app.use(passport.session());
  const config = {
    github_app_client_id: "client-id",
    github_app_client_secret: "client-secret",
    github_allowed_logins: allowed,
    ...extraConfig,
  };
  app.use("/auth", createAuthRouter({ config, users, fetch }));
  app.get("/me", (req, res) => res.json(req.user || null));
  return { app, store, users };
}

async function startSignIn(agent) {
  const res = await agent.get("/auth/github");
  expect(res.status).toBe(302);
  return new URL(res.headers.location);
}

function storedSessions(store) {
  return JSON.stringify(store.sessions);
}

afterEach(() => vi.restoreAllMocks());

describe("GET /auth/github", () => {
  it("redirects to GitHub with the client id, callback URL and a fresh state", async () => {
    const { app } = buildApp({ fetch: mockGitHub() });
    const agent = request.agent(app);
    const first = await startSignIn(agent);
    const second = await startSignIn(agent);

    expect(first.origin + first.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(first.searchParams.get("client_id")).toBe("client-id");
    expect(first.searchParams.get("redirect_uri")).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/auth\/github\/callback$/,
    );
    expect(first.searchParams.get("state")).toMatch(/^[\w-]{43}$/);
    expect(second.searchParams.get("state")).not.toBe(first.searchParams.get("state"));
  });

  it("uses PUBLIC_URL's callback outside production, and the request's in production", async () => {
    const public_url = "https://laptop.tail1234.ts.net";
    const local = buildApp({ fetch: mockGitHub(), extraConfig: { public_url } });
    const url = await startSignIn(request.agent(local.app));
    expect(url.searchParams.get("redirect_uri")).toBe(`${public_url}/auth/github/callback`);

    const hosted = buildApp({ fetch: mockGitHub(), extraConfig: { public_url, production: true } });
    const hostedUrl = await startSignIn(request.agent(hosted.app));
    expect(hostedUrl.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
  });
});

describe("GET /auth/github/callback", () => {
  it("creates a new user and keeps only the user id in the session", async () => {
    const fetch = mockGitHub();
    const { app, store, users } = buildApp({ fetch });
    const log = vi.spyOn(console, "log");
    const error = vi.spyOn(console, "error");
    const agent = request.agent(app);
    const state = (await startSignIn(agent)).searchParams.get("state");

    const res = await agent.get(`/auth/github/callback?code=good-code&state=${state}`);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/");

    expect(users.rows).toEqual([
      { id: "1", githubUserId: "42", login: "octocat", name: "Mona", avatarUrl: "https://a/x.png" },
    ]);
    const sessions = Object.values(store.sessions).map((sess) => JSON.parse(sess));
    expect(sessions).toHaveLength(1);
    expect(sessions[0].passport).toEqual({ user: "1" });
    expect(sessions[0]).not.toHaveProperty("oauthState");

    expect((await agent.get("/me")).body).toMatchObject({ id: "1", login: "octocat" });

    // The token went to /user once and nowhere else
    const userCalls = fetch.mock.calls.filter(([url]) => url === "https://api.github.com/user");
    expect(userCalls).toHaveLength(1);
    expect(storedSessions(store)).not.toContain(TOKEN);
    expect(JSON.stringify(users.rows)).not.toContain(TOKEN);
    expect(JSON.stringify([log.mock.calls, error.mock.calls])).not.toContain(TOKEN);
  });

  it("reuses a returning user and refreshes their profile", async () => {
    const users = memoryUsers();
    await users.upsertFromGitHub({
      githubUserId: 7,
      login: "someone-else",
      name: null,
      avatarUrl: null,
    });
    await users.upsertFromGitHub({
      githubUserId: 42,
      login: "old-login",
      name: null,
      avatarUrl: null,
    });
    const { app, store } = buildApp({
      fetch: mockGitHub({ id: 42, login: "octocat", name: "Mona", avatar_url: null }),
      users,
    });
    const agent = request.agent(app);
    const state = (await startSignIn(agent)).searchParams.get("state");

    await agent.get(`/auth/github/callback?code=good-code&state=${state}`).expect(302, /\//);

    expect(users.rows).toHaveLength(2);
    expect(users.rows[1]).toMatchObject({
      id: "2",
      githubUserId: "42",
      login: "octocat",
      name: "Mona",
    });
    const [sess] = Object.values(store.sessions).map((s) => JSON.parse(s));
    expect(sess.passport).toEqual({ user: "2" });
  });

  it("rejects a state that doesn't match, without calling GitHub", async () => {
    const fetch = mockGitHub();
    const { app, users } = buildApp({ fetch });
    const agent = request.agent(app);
    await startSignIn(agent);

    const res = await agent.get("/auth/github/callback?code=good-code&state=forged");
    expect(res.headers.location).toBe("/login?error=state");
    expect(fetch).not.toHaveBeenCalled();
    expect(users.rows).toEqual([]);
    expect((await agent.get("/me")).body).toBeNull();
  });

  it("rejects a callback with no sign-in started, and a state used twice", async () => {
    const fetch = mockGitHub();
    const { app } = buildApp({ fetch });

    const fresh = await request(app).get("/auth/github/callback?code=good-code&state=x");
    expect(fresh.headers.location).toBe("/login?error=state");

    const agent = request.agent(app);
    const state = (await startSignIn(agent)).searchParams.get("state");
    const replay = await agent.get(`/auth/github/callback?code=good-code&state=${state}`);
    expect(replay.headers.location).toBe("/");
    const again = await agent.get(`/auth/github/callback?code=good-code&state=${state}`);
    expect(again.headers.location).toBe("/login?error=state");
  });

  it("sends the user back to sign-in when they cancel on GitHub", async () => {
    const fetch = mockGitHub();
    const { app } = buildApp({ fetch });
    const agent = request.agent(app);
    const state = (await startSignIn(agent)).searchParams.get("state");

    const res = await agent.get(`/auth/github/callback?error=access_denied&state=${state}`);
    expect(res.headers.location).toBe("/login?error=denied");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails sign-in when GitHub rejects the code, without logging the response", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { app, users } = buildApp({ fetch: mockGitHub() });
    const agent = request.agent(app);
    const state = (await startSignIn(agent)).searchParams.get("state");

    const res = await agent.get(`/auth/github/callback?code=bad-code&state=${state}`);
    expect(res.headers.location).toBe("/login?error=github");
    expect(users.rows).toEqual([]);
    expect(error).toHaveBeenCalledWith(
      "GitHub sign-in failed: GitHub token exchange failed: bad_verification_code",
    );
  });

  it("turns away logins that aren't on the allow list", async () => {
    const { app, users } = buildApp({ fetch: mockGitHub(), allowed: ["the-owner"] });
    const agent = request.agent(app);
    const state = (await startSignIn(agent)).searchParams.get("state");

    const res = await agent.get(`/auth/github/callback?code=good-code&state=${state}`);
    expect(res.headers.location).toBe("/login?error=account");
    expect(users.rows).toEqual([]);
  });
});

describe("logout", () => {
  it("is a POST only", async () => {
    const { app } = buildApp({ fetch: mockGitHub() });
    await request(app).get("/auth/logout").expect(404);
    const res = await request(app).post("/auth/logout");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");
  });

  it("signs the user out", async () => {
    const { app } = buildApp({ fetch: mockGitHub() });
    const agent = request.agent(app);
    const state = (await startSignIn(agent)).searchParams.get("state");
    await agent.get(`/auth/github/callback?code=good-code&state=${state}`);
    expect((await agent.get("/me")).body).toMatchObject({ login: "octocat" });

    await agent.post("/auth/logout").expect(302);
    expect((await agent.get("/me")).body).toBeNull();
  });
});
