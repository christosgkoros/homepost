import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");

// The real app.js with Postgres stubbed for users and settings (as in routes/mastodon.test.js),
// and the account, Mastodon store and client replaced on app.locals
const config = require("../config");
config.express_session_secret = "test-secret";
config.database_url = "postgres://test:test@127.0.0.1:1/unused"; //never connected: query is stubbed
const { getPool } = require("../db/pool");
const { MastodonError } = require("../util/mastodon");
const { INSTALLATIONS_URL } = require("./account");
const app = require("../app");

const USER = { id: "1", github_user_id: "42", github_login: "mona", name: "Mona" };
const INSTANCE = "https://mastodon.example";
const APP = { clientId: "client-id", clientSecret: "client-secret" };

let session;
let connection;
let store;
let client;
let account;
const realLocals = { ...app.locals };

beforeEach(() => {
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
  vi.spyOn(console, "log").mockImplementation(() => {});
  session = {
    passport: { user: USER.id },
    save: (done) => done(),
    destroy: vi.fn(function (done) {
      session.destroyed = true;
      done();
    }),
  };
  connection = {
    instance: INSTANCE,
    handle: "@mona@mastodon.example",
    scopes: "write:statuses profile",
  };
  store = {
    getConnection: vi.fn(async () => connection),
    getToken: vi.fn(async () => (connection ? "user-token" : null)),
    findApp: vi.fn(async () => APP),
    deleteConnection: vi.fn(async () => {}),
  };
  client = { revokeToken: vi.fn(async () => {}) };
  account = { deleteUser: vi.fn(async () => {}) };
  Object.assign(app.locals, { mastodonStore: store, mastodonClient: client, account });
});

afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(app.locals, realLocals);
});

// Every request shares one session, so the CSRF token carries over
function signedIn() {
  const outer = express();
  outer.use((req, res, next) => {
    req.session = session;
    next();
  });
  outer.use(app);
  return outer;
}

async function confirmPage() {
  const page = await request(signedIn()).get("/account/delete");
  expect(page.status).toBe(200);
  return page.text;
}

async function deleteAccount() {
  const _csrf = (await confirmPage()).match(/name="_csrf" value="([\w-]+)"/)[1];
  return request(signedIn()).post("/account/delete").type("form").send({ _csrf });
}

describe("the account page", () => {
  const USED = new Date("2026-12-20T09:15:00Z");
  let settings;
  let githubApp;

  beforeEach(() => {
    connection = { ...connection, lastUsedAt: USED };
    settings = {
      get: vi.fn(async () => ({
        installationId: "7",
        repoId: "8",
        repoFullName: "mona/blog",
        repoLastUsedAt: USED,
        aiModel: "anthropic/claude-x",
      })),
      getOpenRouterConnection: vi.fn(async () => ({ lastUsedAt: null })),
      clearRepo: vi.fn(async () => {}),
      deleteOpenRouterKey: vi.fn(async () => {}),
      clearAiModel: vi.fn(async () => {}),
    };
    githubApp = {
      getInstallationPermissions: vi.fn(async () => ({ contents: "write", metadata: "read" })),
    };
    Object.assign(app.locals, { settings, githubApp });
  });

  async function accountPage() {
    const page = await request(signedIn()).get("/account");
    expect(page.status).toBe(200);
    return page.text;
  }

  async function disconnect(name) {
    const _csrf = (await accountPage()).match(/name="_csrf" value="([\w-]+)"/)[1];
    return request(signedIn()).post(`/account/${name}/disconnect`).type("form").send({ _csrf });
  }

  it("is linked from the top bar, and /settings points to it", async () => {
    expect(await accountPage()).toContain('<a class="link-button" href="/account">Account</a>');
    const settingsPage = await request(signedIn()).get("/settings");
    expect(settingsPage.text).toContain('href="/account"');
  });

  it("lists the repo with its App permissions, Mastodon and OpenRouter, with last use", async () => {
    const html = await accountPage();
    expect(html).toContain("<strong>mona/blog</strong>");
    expect(html).toMatch(/<code>contents: write<\/code>,\s<code>metadata: read<\/code>/);
    expect(githubApp.getInstallationPermissions).toHaveBeenCalledWith("7");
    expect(html).toContain("<strong>@mona@mastodon.example</strong>");
    expect(html).toContain("<code>write:statuses profile</code>");
    expect(html).toContain("<code>anthropic/claude-x</code>");
    expect(html).toContain('<time datetime="2026-12-20T09:15:00.000Z">2026-12-20 09:15 UTC</time>');
    expect(html.match(/2026-12-20 09:15 UTC/g)).toHaveLength(2); //repo and Mastodon
    expect(html).toContain("Last used: never"); //OpenRouter
    for (const name of ["repo", "mastodon", "openrouter"]) {
      expect(html).toMatch(
        new RegExp(
          `action="/account/${name}/disconnect" method="POST"><input type="hidden" name="_csrf" value="[\\w-]{43}"`,
        ),
      );
    }
    expect(html).toContain('href="/account/delete"');
  });

  it("shows the default model and says what isn't connected", async () => {
    settings.get.mockResolvedValue({ installationId: null, repoId: null, repoFullName: null });
    settings.getOpenRouterConnection.mockResolvedValue(null);
    connection = null;
    const html = await accountPage();
    expect(html.match(/Not connected\./g)).toHaveLength(3);
    expect(html).not.toContain("/disconnect");
    expect(githubApp.getInstallationPermissions).not.toHaveBeenCalled();

    settings.getOpenRouterConnection.mockResolvedValue({ lastUsedAt: null });
    expect(await accountPage()).toContain(`<code>${require("../util/ai").DEFAULT_MODEL}</code>`);
  });

  it("still renders when GitHub can't be asked for the permissions", async () => {
    githubApp.getInstallationPermissions.mockRejectedValue(new Error("GitHub GET failed: 502"));
    const html = await accountPage();
    expect(html).toContain("<strong>mona/blog</strong>");
    expect(html).toContain("permissions couldn't be loaded");
  });

  it("disconnects the blog repo", async () => {
    const res = await disconnect("repo");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/account?disconnected=repo");
    expect(settings.clearRepo).toHaveBeenCalledWith("1");
    const html = (await request(signedIn()).get(res.headers.location)).text;
    expect(html).toContain("Blog repository disconnected.");
  });

  it("disconnects Mastodon, revoking the token at the instance", async () => {
    const res = await disconnect("mastodon");
    expect(res.headers.location).toBe("/account?disconnected=mastodon");
    expect(client.revokeToken).toHaveBeenCalledWith(INSTANCE, { ...APP, token: "user-token" });
    expect(store.deleteConnection).toHaveBeenCalledWith("1");
  });

  it("disconnects OpenRouter, forgetting the key and the model", async () => {
    const res = await disconnect("openrouter");
    expect(res.headers.location).toBe("/account?disconnected=openrouter");
    expect(settings.deleteOpenRouterKey).toHaveBeenCalledWith("1");
    expect(settings.clearAiModel).toHaveBeenCalledWith("1");
  });

  it("refuses each disconnect without the CSRF token", async () => {
    await accountPage();
    for (const name of ["repo", "mastodon", "openrouter"]) {
      const res = await request(signedIn()).post(`/account/${name}/disconnect`).type("form");
      expect(res.status).toBe(403);
    }
    expect(settings.clearRepo).not.toHaveBeenCalled();
    expect(store.deleteConnection).not.toHaveBeenCalled();
    expect(client.revokeToken).not.toHaveBeenCalled();
    expect(settings.deleteOpenRouterKey).not.toHaveBeenCalled();
  });

  it("ignores an unknown notice", async () => {
    const res = await request(signedIn()).get("/account?disconnected=__proto__");
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('role="status"');
  });
});

describe("the delete account flow", () => {
  it("is on the account page, with a confirmation step", async () => {
    Object.assign(app.locals, {
      githubApp: { getInstallationPermissions: async () => ({}) },
    });
    const page = await request(signedIn()).get("/account");
    expect(page.text).toContain('href="/account/delete"');
    expect(account.deleteUser).not.toHaveBeenCalled();
  });

  it("asks for confirmation with a CSRF-protected POST form", async () => {
    const html = await confirmPage();
    expect(html).toContain('action="/account/delete" method="POST"');
    expect(html).toContain("Delete my account");
    expect(html.match(/name="_csrf" value="[\w-]{43}"/g)).toHaveLength(2); //sign out, delete
    expect(account.deleteUser).not.toHaveBeenCalled();
  });
});

describe("POST /account/delete", () => {
  it("revokes the Mastodon token, then deletes the user", async () => {
    const res = await deleteAccount();
    expect(res.status).toBe(200);
    expect(client.revokeToken).toHaveBeenCalledWith(INSTANCE, { ...APP, token: "user-token" });
    expect(account.deleteUser).toHaveBeenCalledWith("1");
    expect(client.revokeToken.mock.invocationCallOrder[0]).toBeLessThan(
      account.deleteUser.mock.invocationCallOrder[0],
    );
  });

  it("signs the user out and links to their GitHub installations", async () => {
    const res = await deleteAccount();
    expect(session.destroy).toHaveBeenCalled();
    expect(res.text).toContain("Account deleted");
    expect(res.text).toContain(`href="${INSTALLATIONS_URL}"`);
    expect(INSTALLATIONS_URL).toBe("https://github.com/settings/installations");
    expect(res.text).not.toContain('action="/auth/logout"'); //no signed-in header
    expect(res.headers["set-cookie"]?.join()).toMatch(/connect\.sid=;/);
  });

  it("still deletes when revoking fails", async () => {
    client.revokeToken.mockRejectedValue(new MastodonError("Mastodon token revocation failed"));
    const res = await deleteAccount();
    expect(res.status).toBe(200);
    expect(account.deleteUser).toHaveBeenCalledWith("1");
  });

  describe("with Bluesky connected", () => {
    const DID = "did:plc:abcdefghijklmnopqrstuvwx";
    let bluesky;

    beforeEach(() => {
      bluesky = {
        revoke: vi.fn(async () => {}),
        store: {
          getConnection: vi.fn(async () => ({ did: DID })),
          deleteConnection: vi.fn(async () => {}),
        },
      };
      app.locals.blueskyClientFor = vi.fn(async () => ({ revoke: bluesky.revoke }));
      app.locals.blueskyStore = bluesky.store;
    });

    it("revokes the Bluesky session before deleting the user", async () => {
      const res = await deleteAccount();
      expect(res.status).toBe(200);
      expect(bluesky.revoke).toHaveBeenCalledWith(DID);
      expect(bluesky.store.deleteConnection).toHaveBeenCalledWith("1");
      expect(bluesky.revoke.mock.invocationCallOrder[0]).toBeLessThan(
        account.deleteUser.mock.invocationCallOrder[0],
      );
    });

    it("still deletes the user when revoking or reading the connection fails", async () => {
      bluesky.revoke.mockRejectedValue(new Error("unreachable"));
      expect((await deleteAccount()).status).toBe(200);
      bluesky.store.getConnection.mockRejectedValue(new Error("could not decrypt"));
      expect((await deleteAccount()).status).toBe(200);
      expect(account.deleteUser).toHaveBeenCalledTimes(2);
    });
  });

  it("still deletes when the Mastodon connection can't be read", async () => {
    store.getConnection.mockRejectedValue(new Error("could not decrypt"));
    const res = await deleteAccount();
    expect(res.status).toBe(200);
    expect(account.deleteUser).toHaveBeenCalledWith("1");
  });

  it("deletes a user who never connected Mastodon without calling an instance", async () => {
    connection = null;
    await deleteAccount();
    expect(client.revokeToken).not.toHaveBeenCalled();
    expect(account.deleteUser).toHaveBeenCalledWith("1");
  });

  it("refuses a POST without the CSRF token", async () => {
    await confirmPage();
    const res = await request(signedIn()).post("/account/delete").type("form");
    expect(res.status).toBe(403);
    expect(client.revokeToken).not.toHaveBeenCalled();
    expect(account.deleteUser).not.toHaveBeenCalled();
    expect(session.destroy).not.toHaveBeenCalled();
  });

  it("keeps the user signed in when the deletion fails", async () => {
    account.deleteUser.mockRejectedValue(new Error('duplicate key "mona"'));
    const res = await deleteAccount();
    expect(res.status).toBe(500);
    expect(session.destroy).not.toHaveBeenCalled();
  });

  it("logs nothing about the user but their id", async () => {
    store.getConnection.mockRejectedValue(new Error("lookup failed"));
    account.deleteUser.mockRejectedValue(new Error('duplicate key "mona"'));
    await deleteAccount();
    account.deleteUser.mockResolvedValue();
    await deleteAccount();
    const logged = JSON.stringify([console.error.mock.calls, console.log.mock.calls]);
    expect(logged).toContain("user 1");
    for (const secret of ["user-token", "mona", "Mona", "42", INSTANCE]) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe("signed out", () => {
  it("sends the account page to sign in", async () => {
    const res = await request(app).get("/account");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");
  });

  it("sends the confirmation page to sign in", async () => {
    const res = await request(app).get("/account/delete");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/login");
  });
});
