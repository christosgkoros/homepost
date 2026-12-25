import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");

// The real app.js with Postgres stubbed for users and settings (as in routes/settings.test.js),
// and the Mastodon store and client replaced on app.locals
const config = require("../config");
config.express_session_secret = "test-secret";
config.database_url = "postgres://test:test@127.0.0.1:1/unused"; //never connected: query is stubbed
//Bluesky off: with a key, /settings would query bluesky_connections, which isn't stubbed here
config.bluesky_oauth_private_key = "";
const { getPool } = require("../db/pool");
const { MastodonError } = require("../util/mastodon");
const { LIMITS, limiters } = require("../util/rateLimit");
const app = require("../app");
// As in production: without it every render recompiles the template, and the connect-limit test
// renders the disclosure screen more times than the limit, which timed out on a busy machine
app.set("view cache", true);

const USER = { id: "1", github_user_id: "42", github_login: "mona", name: "Mona" };
const INSTANCE = "https://mastodon.example";
const APP = { clientId: "client-id", clientSecret: "client-secret" };
const CALLBACK = /^http:\/\/127\.0\.0\.1:\d+\/settings\/mastodon\/callback$/;

let session;
let connection;
let store;
let client;
const realLocals = { store: app.locals.mastodonStore, client: app.locals.mastodonClient };

beforeEach(async () => {
  await limiters.mastodon.resetKey(`user:${USER.id}`);
  vi.spyOn(getPool(config.database_url), "query").mockImplementation(async (sql) => {
    if (sql.includes("FROM users")) return { rows: [USER] };
    if (sql.includes("FROM settings")) {
      return { rows: [{ installation_id: "7", repo_id: "8", repo_full_name: "mona/blog" }] };
    }
    if (sql.includes("FROM secrets")) return { rows: [] }; //no OpenRouter key
    if (sql.includes("FROM bluesky_connections")) return { rows: [] }; //keyless loopback client
    throw new Error(`Unexpected query in test: ${sql}`);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  session = { passport: { user: USER.id }, save: (done) => done() };
  connection = null;
  store = {
    getConnection: vi.fn(async () => connection),
    getToken: vi.fn(async () => (connection ? "user-token" : null)),
    findApp: vi.fn(async () => APP),
    saveConnection: vi.fn(async () => {}),
    deleteConnection: vi.fn(async () => {}),
  };
  client = {
    scopesFor: vi.fn(async () => "write:statuses profile"),
    registerApp: vi.fn(async () => APP),
    authorizeUrl: vi.fn(
      (instance, { clientId, redirectUri, state, scopes }) =>
        `${instance}/oauth/authorize?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, scope: scopes, state })}`,
    ),
    exchangeCode: vi.fn(async () => "user-token"),
    accountHandle: vi.fn(async () => "@mona@mastodon.example"),
    revokeToken: vi.fn(async () => {}),
  };
  app.locals.mastodonStore = store;
  app.locals.mastodonClient = client;
});

afterEach(() => {
  vi.restoreAllMocks();
  app.locals.mastodonStore = realLocals.store;
  app.locals.mastodonClient = realLocals.client;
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

async function connect(instance = "@mona@mastodon.example") {
  const _csrf = await csrf();
  return request(signedIn())
    .post("/settings/mastodon/connect")
    .type("form")
    .send({ _csrf, instance });
}

const callback = (query) => request(signedIn()).get(`/settings/mastodon/callback?${query}`);

describe("the Mastodon section of /settings", () => {
  it("offers to connect when not connected", async () => {
    const html = await settingsPage();
    //a GET to the disclosure screen, so no CSRF token in the URL; its Continue is the POST
    expect(html).toContain('action="/settings/mastodon/connect" method="GET"');
    expect(html).toContain('name="instance"');
    expect(html).toContain("Connect Mastodon");
    expect(html).not.toContain("/settings/mastodon/disconnect");
    //sign out, settings, post check, and Connect Bluesky (the keyless loopback client on 127.0.0.1)
    expect(html.match(/name="_csrf" value="[\w-]{43}"/g)).toHaveLength(4);
  });

  it("shows the handle and a disconnect button when connected", async () => {
    connection = { instance: INSTANCE, handle: "@mona@mastodon.example" };
    const html = await settingsPage();
    expect(html).toContain("Connected as <strong>@mona@mastodon.example</strong>");
    expect(html).toContain('action="/settings/mastodon/disconnect"');
    expect(html).not.toContain('name="instance"');
  });

  it("shows the instance when the connection has no profile scope to read the handle", async () => {
    connection = { instance: INSTANCE, handle: "", scopes: "write:statuses" };
    const html = await settingsPage();
    expect(html).toContain("Connected on <strong>mastodon.example</strong>");
  });

  it("asks a connection without write:media to reconnect to share photos", async () => {
    connection = { instance: INSTANCE, handle: "@mona@mastodon.example", scopes: "write:statuses" };
    expect(await settingsPage()).toContain("Reconnect Mastodon to share photos");
    connection = {
      instance: INSTANCE,
      handle: "@mona@mastodon.example",
      scopes: "write:statuses write:media profile",
    };
    expect(await settingsPage()).not.toContain("Reconnect Mastodon to share photos");
  });

  it.each([
    ["connected", 'role="status">Mastodon connected.'],
    ["disconnected", 'role="status">Mastodon disconnected.'],
    ["state", "expired or didn't come from here"],
    ["denied", "access wasn't granted"],
    ["failed", "Couldn't connect to Mastodon"],
    ["instance", "Enter a Mastodon instance"],
  ])("shows the outcome %s", async (outcome, text) => {
    expect(await settingsPage(`?mastodon=${outcome}`)).toContain(text);
  });

  it("ignores unknown outcomes", async () => {
    expect(await settingsPage("?mastodon=toString")).not.toContain('role="alert"');
  });
});

describe("GET /settings/mastodon/connect", () => {
  const screen = (instance) =>
    request(signedIn()).get(
      `/settings/mastodon/connect?${new URLSearchParams({ instance }).toString()}`,
    );

  it("says what connecting grants before anything is sent to the instance", async () => {
    await csrf(); //the settings page creates the session's token
    const res = await screen("@mona@mastodon.example");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Connect Mastodon on mastodon.example");
    expect(res.text).toContain(
      "Homepost will be able to post statuses, upload the photos you attach to them, and read your own profile, to show which account is connected. Nothing else.",
    );
    expect(res.text).toContain("You can disconnect any time.");
    expect(res.text).toContain(
      'href="https://github.com/christosgkoros/homepost/blob/main/SECURITY.md"',
    );
    expect(res.text).toContain('<a class="button" href="/settings#mastodon">Cancel</a>');
    expect(client.registerApp).not.toHaveBeenCalled();
    expect(session.mastodonOAuth).toBeUndefined();
  });

  it("continues through the CSRF-protected POST with the instance", async () => {
    await csrf();
    const html = (await screen("@mona@mastodon.example")).text;
    const form = html.match(
      /<form action="\/settings\/mastodon\/connect" method="POST">.*?<\/form>/,
    );
    expect(form).not.toBeNull();
    const field = (name) => form[0].match(new RegExp(`name="${name}" value="([^"]*)"`))[1];
    expect(field("_csrf")).toBe(session.csrfToken);
    expect(field("instance")).toBe("@mona@mastodon.example");

    const res = await request(signedIn())
      .post("/settings/mastodon/connect")
      .type("form")
      .send({ _csrf: field("_csrf"), instance: field("instance") });
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/^https:\/\/mastodon\.example\/oauth\/authorize\?/);
  });

  it("sends an instance that isn't one back to /settings", async () => {
    for (const instance of ["", "http://mastodon.example", "10.0.0.1", 'm.example"><b>']) {
      const res = await screen(instance);
      expect(res.headers.location).toBe("/settings?mastodon=instance");
    }
  });

  it("is not counted against the Mastodon connect limit", async () => {
    for (let i = 0; i <= LIMITS.mastodon.limit; i++) {
      expect((await screen("mastodon.example")).status).toBe(200);
    }
    expect((await connect()).status).toBe(302);
  });
});

describe("POST /settings/mastodon/connect", () => {
  it("registers or reuses the app, keeps a one-time state and redirects to the instance", async () => {
    const res = await connect();
    expect(res.status).toBe(302);
    expect(client.scopesFor).toHaveBeenCalledWith(INSTANCE);
    expect(client.registerApp).toHaveBeenCalledWith(
      INSTANCE,
      expect.stringMatching(CALLBACK),
      "write:statuses profile",
    );
    const { state, instance, scopes } = session.mastodonOAuth;
    expect(instance).toBe(INSTANCE);
    expect(scopes).toBe("write:statuses profile");
    expect(state).toMatch(/^[\w-]{43}$/);
    const location = new URL(res.headers.location);
    expect(location.origin + location.pathname).toBe(`${INSTANCE}/oauth/authorize`);
    expect(location.searchParams.get("state")).toBe(state);
    expect(location.searchParams.get("scope")).toBe("write:statuses profile");
    expect(location.searchParams.get("redirect_uri")).toMatch(CALLBACK);
  });

  it("asks an instance without the profile scope for write:statuses only", async () => {
    client.scopesFor.mockResolvedValue("write:statuses");
    await csrf();
    const res = await connect(INSTANCE);
    expect(client.registerApp).toHaveBeenCalledWith(
      INSTANCE,
      expect.stringMatching(CALLBACK),
      "write:statuses",
    );
    expect(new URL(res.headers.location).searchParams.get("scope")).toBe("write:statuses");
  });

  it("sends an invalid instance back to settings without calling anything", async () => {
    const res = await connect("http://10.0.0.1");
    expect(res.headers.location).toBe("/settings?mastodon=instance");
    expect(client.registerApp).not.toHaveBeenCalled();
    expect(session.mastodonOAuth).toBeUndefined();
  });

  it("reports an instance that can't register the app", async () => {
    client.registerApp.mockRejectedValue(new MastodonError("Mastodon app registration failed"));
    const res = await connect();
    expect(res.headers.location).toBe("/settings?mastodon=failed");
    expect(session.mastodonOAuth).toBeUndefined();
  });

  it("refuses a POST without the CSRF token", async () => {
    await csrf();
    const res = await request(signedIn())
      .post("/settings/mastodon/connect")
      .type("form")
      .send({ instance: "mastodon.example" });
    expect(res.status).toBe(403);
    expect(client.registerApp).not.toHaveBeenCalled();
  });
});

describe("GET /settings/mastodon/callback", () => {
  async function started() {
    await connect();
    return session.mastodonOAuth.state;
  }

  it("exchanges the code, verifies the account and stores the token", async () => {
    const state = await started();
    const res = await callback(`code=the-code&state=${state}`);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/settings?mastodon=connected");
    expect(client.exchangeCode).toHaveBeenCalledWith(INSTANCE, {
      ...APP,
      redirectUri: expect.stringMatching(CALLBACK),
      code: "the-code",
      scopes: "write:statuses profile",
    });
    expect(client.accountHandle).toHaveBeenCalledWith(
      INSTANCE,
      "user-token",
      "write:statuses profile",
    );
    expect(store.saveConnection).toHaveBeenCalledWith("1", {
      instance: INSTANCE,
      handle: "@mona@mastodon.example",
      token: "user-token",
      scopes: "write:statuses profile",
    });
    expect(session.mastodonOAuth).toBeUndefined();
  });

  it("uses each state once: a repeated callback gets the first outcome and does nothing", async () => {
    const state = await started();
    await callback(`code=the-code&state=${state}`);
    const again = await callback(`code=the-code&state=${state}`);
    expect(again.headers.location).toBe("/settings?mastodon=connected");
    expect(client.exchangeCode).toHaveBeenCalledTimes(1);
    expect(store.saveConnection).toHaveBeenCalledTimes(1);
  });

  it("repeats a failure as a failure, not as an expired link", async () => {
    const state = await started();
    client.accountHandle.mockRejectedValue(new MastodonError("Mastodon account check failed"));
    await callback(`code=the-code&state=${state}`);
    const again = await callback(`code=the-code&state=${state}`);
    expect(again.headers.location).toBe("/settings?mastodon=failed");
    expect(client.exchangeCode).toHaveBeenCalledTimes(1);
  });

  it("still calls a different, unknown state expired after a callback", async () => {
    const state = await started();
    await callback(`code=the-code&state=${state}`);
    const other = await callback("code=the-code&state=someone-elses");
    expect(other.headers.location).toBe("/settings?mastodon=state");
  });

  it.each([
    ["a wrong state", "code=the-code&state=wrong"],
    ["no state", "code=the-code"],
  ])("rejects %s and stores nothing", async (_, query) => {
    await started();
    const res = await callback(query);
    expect(res.headers.location).toBe("/settings?mastodon=state");
    expect(client.exchangeCode).not.toHaveBeenCalled();
    expect(store.saveConnection).not.toHaveBeenCalled();
    expect(session.mastodonOAuth).toBeUndefined();
  });

  it("rejects a callback that was never started", async () => {
    const res = await callback("code=the-code&state=anything");
    expect(res.headers.location).toBe("/settings?mastodon=state");
    expect(store.saveConnection).not.toHaveBeenCalled();
  });

  it("says so when the user denies access, and stores nothing", async () => {
    const state = await started();
    const res = await callback(`error=access_denied&state=${state}`);
    expect(res.headers.location).toBe("/settings?mastodon=denied");
    expect(client.exchangeCode).not.toHaveBeenCalled();
    expect(store.saveConnection).not.toHaveBeenCalled();
  });

  it("reports a failed exchange and stores nothing", async () => {
    const state = await started();
    client.exchangeCode.mockRejectedValue(new MastodonError("Mastodon token exchange failed"));
    const res = await callback(`code=the-code&state=${state}`);
    expect(res.headers.location).toBe("/settings?mastodon=failed");
    expect(store.saveConnection).not.toHaveBeenCalled();
  });

  it("revokes the new token when the account check fails, and stores nothing", async () => {
    const state = await started();
    client.accountHandle.mockRejectedValue(new MastodonError("Mastodon account check failed"));
    const res = await callback(`code=the-code&state=${state}`);
    expect(res.headers.location).toBe("/settings?mastodon=failed");
    expect(store.saveConnection).not.toHaveBeenCalled();
    expect(client.revokeToken).toHaveBeenCalledWith(INSTANCE, { ...APP, token: "user-token" });
  });

  it("never logs the token", async () => {
    const state = await started();
    store.saveConnection.mockRejectedValue(new Error("database down"));
    await callback(`code=the-code&state=${state}`);
    expect(JSON.stringify(console.error.mock.calls)).not.toContain("user-token");
  });
});

describe("POST /settings/mastodon/disconnect", () => {
  async function disconnect() {
    const _csrf = await csrf();
    return request(signedIn()).post("/settings/mastodon/disconnect").type("form").send({ _csrf });
  }

  beforeEach(() => {
    connection = {
      instance: INSTANCE,
      handle: "@mona@mastodon.example",
      scopes: "write:statuses profile",
    };
  });

  it("revokes the token at the instance, then deletes it", async () => {
    const res = await disconnect();
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/settings?mastodon=disconnected");
    expect(store.findApp).toHaveBeenCalledWith(
      INSTANCE,
      expect.stringMatching(CALLBACK),
      "write:statuses profile",
    );
    expect(client.revokeToken).toHaveBeenCalledWith(INSTANCE, { ...APP, token: "user-token" });
    expect(store.deleteConnection).toHaveBeenCalledWith("1");
  });

  it("still deletes the token when revoking fails", async () => {
    client.revokeToken.mockRejectedValue(new MastodonError("Mastodon token revocation failed"));
    const res = await disconnect();
    expect(res.headers.location).toBe("/settings?mastodon=disconnected");
    expect(store.deleteConnection).toHaveBeenCalledWith("1");
  });

  it("refuses a POST without the CSRF token", async () => {
    await csrf();
    const res = await request(signedIn()).post("/settings/mastodon/disconnect").type("form");
    expect(res.status).toBe(403);
    expect(client.revokeToken).not.toHaveBeenCalled();
    expect(store.deleteConnection).not.toHaveBeenCalled();
  });
});

describe("rate limiting", () => {
  it("limits each user's Mastodon requests", async () => {
    for (let i = 0; i < LIMITS.mastodon.limit; i++) {
      expect((await callback("state=x")).status).toBe(302);
    }
    const res = await callback("state=x");
    expect(res.status).toBe(429);
    expect(res.text).toContain("Too many requests");
  });
});

describe("signed out", () => {
  it("sends the callback to sign in", async () => {
    const res = await request(app).get("/settings/mastodon/callback?code=x&state=y");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");
  });
});
