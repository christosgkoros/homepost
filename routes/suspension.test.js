import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const session = require("express-session");
const request = require("supertest");
const { Passport } = require("passport");
const { configurePassport } = require("../auth/passport");
const { isAuthenticated } = require("../auth/isAuthenticated");
const { sessionOptions } = require("../auth/session");
const { createUsers } = require("../db/users");
const { createAccount } = require("../db/account");
const { openTestDatabase } = require("../db/testDatabase");
const { createAuthRouter } = require("./auth");
const indexRouter = require("./index");

const TOKEN = "ghu_secret-user-token";
const MESSAGE =
  "This account is suspended. If you think this is a mistake, write to the abuse contact on the " +
  '<a href="/terms">terms page</a>.';

// GitHub's token endpoint and /user, answering with the given profile
function mockGitHub(profile) {
  return vi.fn(async (url) => {
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: TOKEN, token_type: "bearer" });
    }
    if (url === "https://api.github.com/user") return Response.json(profile);
    throw new Error(`unexpected fetch ${url}`);
  });
}

// Real Passport, sign-in routes and pages over a real migrated database (PGlite without
// TEST_DATABASE_URL, the local single-user mode's engine)
describe("suspended GitHub accounts", () => {
  let db;
  let pool;
  let users;

  beforeAll(async () => {
    db = await openTestDatabase("suspension");
    pool = db.pool;
    users = createUsers(pool);
  });

  afterAll(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM suspended_github_users");
    await pool.query("DELETE FROM users");
  });

  function buildApp(profile) {
    const passport = configurePassport(new Passport(), users);
    const app = express();
    app.set("views", path.join(import.meta.dirname, "..", "views"));
    app.set("view engine", "pug");
    app.use(express.json());
    app.use(
      session(
        sessionOptions({ secret: "test", store: new session.MemoryStore(), production: false }),
      ),
    );
    app.use(passport.initialize());
    app.use(passport.session());
    const config = {
      github_app_client_id: "client-id",
      github_app_client_secret: "client-secret",
      github_allowed_logins: [],
    };
    app.use("/auth", createAuthRouter({ config, users, fetch: mockGitHub(profile) }));
    app.get("/me", (req, res) => res.json(req.user || null));
    app.get("/protected", isAuthenticated, (req, res) => res.send("signed in"));
    app.use("/", indexRouter);
    return app;
  }

  async function signIn(agent) {
    const start = await agent.get("/auth/github").expect(302);
    const state = new URL(start.headers.location).searchParams.get("state");
    return agent.get(`/auth/github/callback?code=good-code&state=${state}`);
  }

  async function suspend(githubUserId, login) {
    await pool.query(
      "INSERT INTO suspended_github_users (github_user_id, github_login, reason) VALUES ($1, $2, 'spam')",
      [githubUserId, login],
    );
  }

  async function userRows() {
    const { rows } = await pool.query(
      "SELECT github_user_id::text AS id, github_login, name FROM users ORDER BY id",
    );
    return rows;
  }

  it("turns a suspended account away at sign-in and shows why", async () => {
    await suspend(42, "octocat");
    const agent = request.agent(buildApp({ id: 42, login: "octocat", name: "Mona" }));

    const res = await signIn(agent);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login?error=suspended");
    expect(await userRows()).toEqual([]);
    expect((await agent.get("/me")).body).toBeNull();

    const page = await agent.get(res.headers.location).expect(200);
    expect(page.text).toContain(MESSAGE);
  });

  it("doesn't refresh a suspended account's existing users row", async () => {
    await users.upsertFromGitHub({ githubUserId: 42, login: "old", name: null, avatarUrl: null });
    await suspend(42, "old");
    const agent = request.agent(buildApp({ id: 42, login: "octocat", name: "Mona" }));

    expect((await signIn(agent)).headers.location).toBe("/login?error=suspended");
    expect(await userRows()).toEqual([{ id: "42", github_login: "old", name: null }]);
  });

  it("signs out a session on its next request once the account is suspended", async () => {
    const agent = request.agent(buildApp({ id: 42, login: "octocat", name: "Mona" }));
    expect((await signIn(agent)).headers.location).toBe("/");
    await agent.get("/protected").expect(200, "signed in");
    expect((await agent.get("/me")).body).toMatchObject({ login: "octocat" });

    await suspend(42, "octocat");

    expect((await agent.get("/me")).body).toBeNull();
    await agent.get("/protected").expect(302).expect("Location", "/login");
    await agent.get("/settings").expect(302).expect("Location", "/login");
    // The composer's JSON publish/suggest endpoint gets the usual signed-out response too
    await agent
      .post("/")
      .set("Accept", "application/json")
      .send({ body: "hi" })
      .expect(302)
      .expect("Location", "/login");
  });

  it("leaves other accounts signed in, and keeps a suspension after the users row is deleted", async () => {
    await suspend(7, "someone-else");
    const agent = request.agent(buildApp({ id: 42, login: "octocat", name: "Mona" }));
    expect((await signIn(agent)).headers.location).toBe("/");
    await agent.get("/protected").expect(200);
    await agent.get("/protected").expect(200); //and on later requests

    const suspended = await users.upsertFromGitHub({
      githubUserId: 7,
      login: "someone-else",
      name: null,
      avatarUrl: null,
    });
    await createAccount(pool).deleteUser(suspended.id);

    const { rows } = await pool.query(
      "SELECT github_user_id::text AS id FROM suspended_github_users",
    );
    expect(rows).toEqual([{ id: "7" }]);
    // Signing in again after deleting the account is still refused
    const again = request.agent(buildApp({ id: 7, login: "someone-else", name: null }));
    expect((await signIn(again)).headers.location).toBe("/login?error=suspended");
    expect((await userRows()).map((row) => row.id)).toEqual(["42"]);
  });
});
