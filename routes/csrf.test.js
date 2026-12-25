import crypto from "node:crypto";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");

// The real app.js, with stand-ins only for what needs outside services: Postgres (users and
// settings queries are answered by a stub) and, for signed-in requests, the stored session.
const config = require("../config");
config.express_session_secret = "test-secret";
config.database_url = "postgres://test:test@127.0.0.1:1/unused"; //never connected: query is stubbed
config.github_app_webhook_secret = "webhook-secret";
const { getPool } = require("../db/pool");
const app = require("../app");

const USER = {
  id: "1",
  github_user_id: "42",
  github_login: "mona",
  name: "Mona",
  avatar_url: null,
};
let settingsRow;

beforeEach(() => {
  settingsRow = {
    installation_id: "7",
    repo_id: "8",
    repo_full_name: "mona/blog",
    content_dir: "content/notes",
  };
  vi.spyOn(getPool(config.database_url), "query").mockImplementation(async (sql) => {
    if (sql.includes("FROM users")) return { rows: [USER] };
    if (sql.includes("FROM settings")) return { rows: settingsRow ? [settingsRow] : [] };
    if (sql.includes("FROM secrets")) return { rows: [] }; //no OpenRouter key
    if (sql.includes("FROM bluesky_connections")) return { rows: [] }; //keyless loopback client
    throw new Error(`Unexpected query in test: ${sql}`);
  });
});

afterEach(() => vi.restoreAllMocks());

// express-session leaves an existing req.session alone, so this signs the app in as USER
// for every request, sharing one session (and so one CSRF token) between them
function signedIn() {
  const session = {
    passport: { user: USER.id },
    save: (done) => done(),
    regenerate: (done) => done(),
  };
  const outer = express();
  outer.use((req, res, next) => {
    req.session = session;
    next();
  });
  outer.use(app);
  return outer;
}

async function tokenFrom(agent) {
  const page = await request(agent).get("/");
  expect(page.status).toBe(200);
  const token = page.text.match(/name="_csrf" value="([\w-]+)"/)?.[1];
  expect(token).toMatch(/^[\w-]{43}$/);
  return token;
}

describe("CSRF across the app", () => {
  const POSTS = [
    "/",
    "/setup",
    "/setup/content",
    "/auth/logout",
    "/settings",
    "/settings/mastodon/connect",
    "/settings/mastodon/disconnect",
    "/settings/bluesky/disconnect",
  ];

  it.each(POSTS)("rejects a signed-out POST %s, with or without a token", async (path) => {
    for (const body of [{}, { _csrf: "forged" }]) {
      const res = await request(app).post(path).type("form").send(body);
      expect(res.status).toBe(403);
      expect(res.text).toContain("Reload the page");
    }
  });

  it.each(POSTS)("rejects a signed-in POST %s without the session's token", async (path) => {
    const agent = signedIn();
    await tokenFrom(agent);
    const missing = await request(agent).post(path).type("form").send({ note: "" });
    expect(missing.status).toBe(403);
    const forged = await request(agent)
      .post(path)
      .type("form")
      .send({ _csrf: "a".repeat(43) });
    expect(forged.status).toBe(403);
    expect(forged.text).toContain("Reload the page");
  });

  it("puts the token in the composer and the sign-out form", async () => {
    const agent = signedIn();
    const page = await request(agent).get("/");
    const fields = page.text.match(/<input type="hidden" name="_csrf" value="[\w-]{43}">/g);
    expect(fields).toHaveLength(2);
  });

  it("accepts POST / with the token", async () => {
    const agent = signedIn();
    const token = await tokenFrom(agent);
    const res = await request(agent).post("/").type("form").send({ _csrf: token, note: "" });
    expect(res.status).toBe(200); //the empty composer: no AI call or commit
    expect(res.text).toContain("<h1>Write</h1>");
  });

  describe("the composer's multipart form", () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const post = (agent, fields) => {
      const req = request(agent).post("/");
      for (const [name, value] of Object.entries(fields)) req.field(name, value);
      return req.attach("photo_1", PNG, "photo.png");
    };

    it("is refused without the session's token, or with a forged one", async () => {
      const agent = signedIn();
      await tokenFrom(agent);
      expect((await post(agent, { note: "" })).status).toBe(403);
      const forged = await post(agent, { _csrf: "a".repeat(43), note: "" });
      expect(forged.status).toBe(403);
      expect(forged.text).toContain("Reload the page");
    });

    it("is refused signed out, token or not", async () => {
      expect((await post(app, { note: "" })).status).toBe(403);
      expect((await post(app, { _csrf: "forged", note: "" })).status).toBe(403);
    });

    it("is accepted with the token", async () => {
      const agent = signedIn();
      const token = await tokenFrom(agent);
      const res = await post(agent, { _csrf: token, note: "" });
      expect(res.status).toBe(200); //the empty composer: no AI call or commit
      expect(res.text).toContain("<h1>Write</h1>");
      expect(res.text).toContain("Your photo wasn't kept");
    });

    it("refuses a fifth photo before reading the form further", async () => {
      const agent = signedIn();
      const req = request(agent)
        .post("/")
        .field("_csrf", await tokenFrom(agent));
      for (let n = 1; n <= 5; n++) req.attach(`photo_${n}`, PNG, "photo.png");
      const res = await req;
      expect(res.status).toBe(413);
      expect(res.text).toContain("Attach at most 4 photos.");
    });
  });

  it("accepts POST /setup with the token", async () => {
    const agent = signedIn();
    const token = await tokenFrom(agent);
    settingsRow = null; //no installation yet: back to /setup, no call to GitHub
    const res = await request(agent).post("/setup").type("form").send({ _csrf: token });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/setup");
  });

  it("accepts POST /auth/logout with the token, from the form or the header", async () => {
    const agent = signedIn();
    const token = await tokenFrom(agent);
    const res = await request(agent).post("/auth/logout").type("form").send({ _csrf: token });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");

    const again = signedIn();
    const header = await request(again)
      .post("/auth/logout")
      .set("X-CSRF-Token", await tokenFrom(again));
    expect(header.status).toBe(302);
  });

  it("leaves signed GitHub webhooks to their HMAC check", async () => {
    const body = JSON.stringify({ zen: "Keep it simple.", hook_id: 1 });
    const signature = crypto.createHmac("sha256", "webhook-secret").update(body).digest("hex");
    const res = await request(app)
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "ping")
      .set("X-Hub-Signature-256", `sha256=${signature}`)
      .send(body);
    expect(res.status).toBe(204);
  });
});
