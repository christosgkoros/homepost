import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const { JoseKey } = require("@atproto/oauth-client-node");

// The real app.js with Postgres stubbed for users and settings (as in routes/mastodon.test.js),
// and app.locals.blueskyClientFor building the real @atproto/oauth-client-node client against
// a fake network (handle DNS, PLC directory, PDS and authorization server) and memory stores.
const config = require("../config");
config.express_session_secret = "test-secret";
config.database_url = "postgres://test:test@127.0.0.1:1/unused"; //never connected: query is stubbed
const { getPool } = require("../db/pool");
const { SCOPE, buildClient } = require("../util/bluesky/client");
const { clientMetadata, blueskyClientFactory } = require("../util/bluesky/oauth");
const { limiters } = require("../util/rateLimit");
const app = require("../app");

const HOST = "127.0.0.1:3000"; //a loopback origin, so the atproto loopback client is used
const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const OTHER_DID = "did:plc:zyxwvutsrqponmlkjihgfedc";
const PDS = "https://pds.example.com";
const ISSUER = "https://auth.example.com";
const GRANULAR = SCOPE.split(" ").filter((s) => s !== "atproto");
const KEY = (await JoseKey.generate(["ES256"], "key-1")).privateJwk;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const didDocument = (did, handle) => ({
  "@context": ["https://www.w3.org/ns/did/v1"],
  id: did,
  alsoKnownAs: [`at://${handle}`],
  service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS }],
});

// Every request the library makes goes to this fake safeFetch. The authorization code is the
// DID of the account that signed in, so a test picks whose tokens come back.
function fakeNetwork({ scopes, granted = SCOPE }) {
  const calls = [];
  const routes = {
    [`GET https://plc.directory/${encodeURIComponent(DID)}`]: () =>
      json(didDocument(DID, "alice.example.com")),
    [`GET https://plc.directory/${encodeURIComponent(OTHER_DID)}`]: () =>
      json(didDocument(OTHER_DID, "mallory.example.com")),
    [`GET ${PDS}/.well-known/oauth-protected-resource`]: () =>
      json({ resource: PDS, authorization_servers: [ISSUER] }),
    [`GET ${ISSUER}/.well-known/oauth-authorization-server`]: () =>
      json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/oauth/authorize`,
        token_endpoint: `${ISSUER}/oauth/token`,
        pushed_authorization_request_endpoint: `${ISSUER}/oauth/par`,
        revocation_endpoint: `${ISSUER}/oauth/revoke`,
        require_pushed_authorization_requests: true,
        authorization_response_iss_parameter_supported: true,
        client_id_metadata_document_supported: true,
        dpop_signing_alg_values_supported: ["ES256"],
        token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
        token_endpoint_auth_signing_alg_values_supported: ["ES256"],
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: scopes,
        protected_resources: [PDS],
      }),
    [`POST ${ISSUER}/oauth/par`]: () =>
      json({ request_uri: "urn:ietf:params:oauth:request_uri:req-1", expires_in: 300 }, 201),
    [`POST ${ISSUER}/oauth/token`]: ({ form }) =>
      json({
        access_token: "access-1",
        refresh_token: "refresh-1",
        token_type: "DPoP",
        expires_in: 3600,
        scope: granted,
        sub: form.code,
      }),
    [`POST ${ISSUER}/oauth/revoke`]: () => new Response(null, { status: 200 }),
  };
  const safeFetch = vi.fn(async (url, options = {}) => {
    const { origin, pathname } = new URL(url);
    const body = options.body ? Buffer.from(options.body).toString() : "";
    const call = {
      key: `${options.method || "GET"} ${origin}${pathname}`,
      headers: options.headers || {},
      form: Object.fromEntries(new URLSearchParams(body)),
    };
    calls.push(call);
    const route = routes[call.key];
    return route ? route(call) : new Response("not found", { status: 404 });
  });
  return { safeFetch, calls };
}

const resolveTxt = async (name) => {
  if (name === "_atproto.alice.example.com") return [[`did=${DID}`]];
  if (name === "_atproto.mallory.example.com") return [[`did=${OTHER_DID}`]];
  throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
};

// One map per table, keyed by user, as db/bluesky.js scopes its stores to one user
function userStore(map, userId) {
  const k = (key) => `${userId}:${key}`;
  return {
    get: async (key) => map.get(k(key)),
    set: async (key, value) => void map.set(k(key), value),
    del: async (key) => void map.delete(k(key)),
  };
}

let sessions; //express sessions by user id
let network;
let states;
let oauthSessions;
let handles;
let saveHandle;
const realLocals = { clientFor: app.locals.blueskyClientFor, store: app.locals.blueskyStore };

function useNetwork(options) {
  network = fakeNetwork(options);
}

beforeEach(async () => {
  await limiters.bluesky.resetKey("user:1");
  await limiters.bluesky.resetKey("user:2");
  vi.spyOn(getPool(config.database_url), "query").mockImplementation(async (sql, params) => {
    if (sql.includes("FROM users")) {
      return { rows: [{ id: params[0], github_user_id: "42", github_login: "mona", name: "M" }] };
    }
    if (sql.includes("FROM settings")) {
      return { rows: [{ installation_id: "7", repo_id: "8", repo_full_name: "mona/blog" }] };
    }
    if (sql.includes("FROM secrets")) return { rows: [] }; //no OpenRouter key
    if (sql.includes("FROM mastodon")) return { rows: [] };
    throw new Error(`Unexpected query in test: ${sql}`);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  sessions = {};
  states = new Map();
  oauthSessions = new Map();
  handles = new Map();
  useNetwork({ scopes: ["atproto", "transition:generic", ...GRANULAR] });
  saveHandle = vi.fn(async (userId, did, handle) => void handles.set(`${userId}:${did}`, handle));
  app.locals.blueskyClientFor = (userId, origin) =>
    buildClient({
      key: KEY,
      stateStore: userStore(states, userId),
      sessionStore: userStore(oauthSessions, userId),
      requestLock: async (name, fn) => fn(),
      clientMetadata: clientMetadata(origin),
      safeFetch: network.safeFetch,
      resolveTxt,
    });
  app.locals.blueskyStore = {
    getConnection: async (userId) => {
      const did = [DID, OTHER_DID].find((d) => oauthSessions.has(`${userId}:${d}`));
      return did ? { did, handle: handles.get(`${userId}:${did}`) ?? null } : null;
    },
    saveHandle,
    deleteConnection: vi.fn(async (userId) => {
      for (const map of [oauthSessions, states, handles]) {
        for (const key of map.keys()) if (key.startsWith(`${userId}:`)) map.delete(key);
      }
    }),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  app.locals.blueskyClientFor = realLocals.clientFor;
  app.locals.blueskyStore = realLocals.store;
});

// Each user's requests share one session, so the CSRF token and pending flow carry over
function as(userId = "1") {
  sessions[userId] ||= { passport: { user: userId }, save: (done) => done() };
  const outer = express();
  outer.use((req, res, next) => {
    req.session = sessions[userId];
    next();
  });
  outer.use(app);
  return outer;
}

async function settingsPage(query = "", userId = "1") {
  const page = await request(as(userId)).get(`/settings${query}`).set("Host", HOST);
  expect(page.status).toBe(200);
  return page.text;
}

async function csrf(userId = "1") {
  return (await settingsPage("", userId)).match(/name="_csrf" value="([\w-]+)"/)[1];
}

async function connect(handle = "@Alice.example.com", userId = "1") {
  const _csrf = await csrf(userId);
  return request(as(userId))
    .post("/settings/bluesky/connect")
    .set("Host", HOST)
    .type("form")
    .send({ _csrf, handle });
}

const par = () => network.calls.find((c) => c.key === `POST ${ISSUER}/oauth/par`);

const callback = (query, userId = "1") =>
  request(as(userId))
    .get(`/oauth/bluesky/callback?${new URLSearchParams(query)}`)
    .set("Host", HOST);

// Connects as user 1 up to the redirect, and returns the state the library sent in its PAR
async function startFlow(handle) {
  expect((await connect(handle)).status).toBe(302);
  return par().form.state;
}

describe("the Bluesky section of /settings", () => {
  it("is hidden in production without BLUESKY_OAUTH_PRIVATE_KEY (no client)", async () => {
    app.locals.blueskyClientFor = null;
    const html = await settingsPage();
    expect(html).not.toContain("Bluesky");
    expect(html).not.toContain("/settings/bluesky/connect");
  });

  it("offers a handle field and Connect Bluesky, with the CSRF token", async () => {
    const html = await settingsPage();
    expect(html).toMatch(
      /action="\/settings\/bluesky\/connect" method="POST"><input type="hidden" name="_csrf" value="[\w-]{43}"/,
    );
    expect(html).toContain('name="handle"');
    expect(html).toContain("Connect Bluesky");
  });

  it("shows the handle when connected", async () => {
    oauthSessions.set(`1:${DID}`, {});
    handles.set(`1:${DID}`, "alice.example.com");
    const html = await settingsPage();
    expect(html).toContain("Connected as <strong>alice.example.com</strong>");
    expect(html).not.toContain('name="handle"');
    expect(html).toMatch(
      /action="\/settings\/bluesky\/disconnect" method="POST"><input type="hidden" name="_csrf" value="[\w-]{43}"/,
    );
  });

  it.each([
    ["connected", 'role="status">Bluesky connected.'],
    ["disconnected", 'role="status">Bluesky disconnected.'],
    ["scope", "doesn't support post-only access"],
    ["state", "expired or didn't come from here"],
    ["denied", "access wasn't granted"],
    ["account", "different Bluesky account"],
    ["handle", "Enter a Bluesky handle"],
    ["failed", "Couldn't connect to Bluesky"],
  ])("shows the outcome %s", async (outcome, text) => {
    expect(await settingsPage(`?bluesky=${outcome}`)).toContain(text);
  });
});

describe("POST /settings/bluesky/connect", () => {
  it("does PAR with PKCE (S256), DPoP and the post-only scope, then redirects", async () => {
    const res = await connect();
    expect(res.status).toBe(302);
    const location = new URL(res.headers.location);
    expect(location.origin + location.pathname).toBe(`${ISSUER}/oauth/authorize`);
    expect(location.searchParams.get("request_uri")).toBe(
      "urn:ietf:params:oauth:request_uri:req-1",
    );

    const { form, headers } = par();
    expect(form.scope).toBe(SCOPE);
    expect(form.scope).not.toContain("transition:generic");
    expect(form.code_challenge_method).toBe("S256");
    expect(form.code_challenge).toMatch(/^[\w-]{43}$/);
    expect(form.state).toMatch(/\S/);
    expect(form.login_hint).toBe("alice.example.com");
    expect(headers.dpop).toMatch(/^ey/);

    // The flow is bound to this user and the DID the handle resolved to
    expect(sessions["1"].blueskyOAuth).toMatchObject({
      userId: "1",
      did: DID,
      handle: "alice.example.com",
    });
    expect([...states.keys()]).toEqual([`1:${form.state}`]);
  });

  it("asks a server that lists only atproto and transition:* (as bsky.social does)", async () => {
    useNetwork({ scopes: ["atproto", "transition:email", "transition:generic"] });
    const res = await connect();
    expect(res.headers.location).toMatch(/\/oauth\/authorize\?/);
    expect(par().form.scope).toBe(SCOPE);
  });

  it("refuses a server that doesn't list atproto, and never asks for more", async () => {
    useNetwork({ scopes: ["transition:generic"] });
    const res = await connect();
    expect(res.headers.location).toBe("/settings?bluesky=scope");
    expect(par()).toBeUndefined();
    expect(states.size).toBe(0);
    expect(sessions["1"].blueskyOAuth).toBeUndefined();
  });

  it.each(["", "not a handle", "https://pds.example.com"])("refuses the handle %j", async (h) => {
    expect((await connect(h)).headers.location).toBe("/settings?bluesky=handle");
    expect(network.calls).toHaveLength(0);
  });

  it("reports a handle that doesn't resolve", async () => {
    expect((await connect("nobody.example.com")).headers.location).toBe("/settings?bluesky=failed");
    expect(par()).toBeUndefined();
  });

  it("is refused without the CSRF token", async () => {
    await csrf();
    const res = await request(as())
      .post("/settings/bluesky/connect")
      .set("Host", HOST)
      .type("form")
      .send({ handle: "alice.example.com" });
    expect(res.status).toBe(403);
    expect(network.calls).toHaveLength(0);
  });

  it("is 404 in production without BLUESKY_OAUTH_PRIVATE_KEY (no client)", async () => {
    const _csrf = await csrf();
    app.locals.blueskyClientFor = null;
    const res = await request(as())
      .post("/settings/bluesky/connect")
      .set("Host", HOST)
      .type("form")
      .send({ _csrf, handle: "alice.example.com" });
    expect(res.status).toBe(404);
  });
});

describe("GET /oauth/bluesky/callback", () => {
  it("stores the connection for a good state and redirects to /settings", async () => {
    const state = await startFlow();
    const res = await callback({ code: DID, state, iss: ISSUER });
    expect(res.headers.location).toBe("/settings?bluesky=connected");
    expect(oauthSessions.has(`1:${DID}`)).toBe(true);
    expect(saveHandle).toHaveBeenCalledWith("1", DID, "alice.example.com");
    expect(sessions["1"].blueskyOAuth).toBeUndefined();
    expect(await settingsPage()).toContain("<strong>alice.example.com</strong>");

    // Each state is good for one callback only
    expect((await callback({ code: DID, state, iss: ISSUER })).headers.location).toBe(
      "/settings?bluesky=state",
    );
  });

  it("refuses a state it didn't issue", async () => {
    await startFlow();
    const res = await callback({ code: DID, state: "forged", iss: ISSUER });
    expect(res.headers.location).toBe("/settings?bluesky=state");
    expect(oauthSessions.size).toBe(0);
    expect(network.calls.some((c) => c.key === `POST ${ISSUER}/oauth/token`)).toBe(false);
  });

  it("refuses a callback with no flow started in this session", async () => {
    const res = await callback({ code: DID, state: "anything", iss: ISSUER });
    expect(res.headers.location).toBe("/settings?bluesky=state");
    expect(oauthSessions.size).toBe(0);
  });

  it("refuses an iss that isn't the authorization server's", async () => {
    const state = await startFlow();
    const res = await callback({ code: DID, state, iss: "https://evil.example" });
    expect(res.headers.location).toBe("/settings?bluesky=failed");
    expect(oauthSessions.size).toBe(0);
    expect(saveHandle).not.toHaveBeenCalled();
  });

  it("discards a session for a different account than the handle resolved to", async () => {
    const state = await startFlow("alice.example.com");
    const res = await callback({ code: OTHER_DID, state, iss: ISSUER });
    expect(res.headers.location).toBe("/settings?bluesky=account");
    expect(oauthSessions.size).toBe(0);
    expect(saveHandle).not.toHaveBeenCalled();
    expect(network.calls.some((c) => c.key === `POST ${ISSUER}/oauth/revoke`)).toBe(true);
  });

  it.each([
    ["more than asked", "atproto transition:generic"],
    ["more alongside the repo scope", `${SCOPE} transition:generic`],
    ["no repo permission", "atproto"],
  ])("signs out and refuses a session granted %s", async (_, granted) => {
    useNetwork({ scopes: ["atproto", "transition:generic"], granted });
    const state = await startFlow();
    const res = await callback({ code: DID, state, iss: ISSUER });
    expect(res.headers.location).toBe("/settings?bluesky=scope");
    expect(oauthSessions.size).toBe(0);
    expect(saveHandle).not.toHaveBeenCalled();
    expect(network.calls.some((c) => c.key === `POST ${ISSUER}/oauth/revoke`)).toBe(true);
  });

  it("refuses another user's state", async () => {
    const state = await startFlow(); //user 1 starts a flow
    await connect("mallory.example.com", "2"); //user 2 has a flow of their own
    const res = await callback({ code: DID, state, iss: ISSUER }, "2");
    expect(res.headers.location).toBe("/settings?bluesky=state");
    expect(oauthSessions.size).toBe(0);
    expect(saveHandle).not.toHaveBeenCalled();
  });

  it("refuses a pending flow that belongs to another user", async () => {
    const state = await startFlow();
    sessions["2"] = { ...sessions["1"], passport: { user: "2" } }; //user 1's session, now user 2
    const res = await callback({ code: DID, state, iss: ISSUER }, "2");
    expect(res.headers.location).toBe("/settings?bluesky=state");
    expect(oauthSessions.size).toBe(0);
  });

  it("saves nothing when access is denied", async () => {
    const state = await startFlow();
    const res = await callback({ error: "access_denied", state, iss: ISSUER });
    expect(res.headers.location).toBe("/settings?bluesky=denied");
    expect(oauthSessions.size).toBe(0);
    expect(states.size).toBe(0);
    expect(saveHandle).not.toHaveBeenCalled();
  });

  it("signs the session out again when the handle can't be saved", async () => {
    saveHandle.mockRejectedValueOnce(new Error("db down"));
    const state = await startFlow();
    const res = await callback({ code: DID, state, iss: ISSUER });
    expect(res.headers.location).toBe("/settings?bluesky=failed");
    expect(oauthSessions.size).toBe(0);
  });
});

describe("POST /settings/bluesky/disconnect", () => {
  async function connected() {
    const state = await startFlow();
    await callback({ code: DID, state, iss: ISSUER });
    expect(oauthSessions.has(`1:${DID}`)).toBe(true);
    network.calls.length = 0;
  }

  async function disconnect(body, userId = "1") {
    return request(as(userId))
      .post("/settings/bluesky/disconnect")
      .set("Host", HOST)
      .type("form")
      .send(body ?? { _csrf: await csrf(userId) });
  }

  it("revokes the token, deletes the connection and says so", async () => {
    await connected();
    const res = await disconnect();
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/settings?bluesky=disconnected");
    const revoke = network.calls.find((c) => c.key === `POST ${ISSUER}/oauth/revoke`);
    expect(revoke.form.token).toBe("access-1");
    expect(app.locals.blueskyStore.deleteConnection).toHaveBeenCalledWith("1");
    expect(oauthSessions.size).toBe(0);
    expect(await settingsPage()).toContain("Connect Bluesky");
  });

  it("still deletes the connection when the authorization server can't be reached", async () => {
    await connected();
    const _csrf = await csrf();
    network.safeFetch.mockImplementation(async () => {
      throw new Error("connect ECONNREFUSED");
    });
    const res = await disconnect({ _csrf });
    expect(res.headers.location).toBe("/settings?bluesky=disconnected");
    expect(app.locals.blueskyStore.deleteConnection).toHaveBeenCalledWith("1");
    expect(oauthSessions.size).toBe(0);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Bluesky token revocation failed"),
    );
  });

  it("redirects without touching anything when nothing is connected", async () => {
    const res = await disconnect();
    expect(res.headers.location).toBe("/settings?bluesky=disconnected");
    expect(app.locals.blueskyStore.deleteConnection).not.toHaveBeenCalled();
    expect(network.calls).toHaveLength(0);
  });

  it("refuses a POST without the CSRF token and keeps the connection", async () => {
    await connected();
    await csrf(); //the session has a token; the form doesn't send it
    const missing = await disconnect({});
    expect(missing.status).toBe(403);
    const forged = await disconnect({ _csrf: "a".repeat(43) });
    expect(forged.status).toBe(403);
    expect(oauthSessions.has(`1:${DID}`)).toBe(true);
    expect(network.calls).toHaveLength(0);
  });

  it("only touches the signed-in user's connection", async () => {
    await connected();
    const res = await disconnect(undefined, "2");
    expect(res.headers.location).toBe("/settings?bluesky=disconnected");
    expect(oauthSessions.has(`1:${DID}`)).toBe(true);
  });

  it("is 404 in production without BLUESKY_OAUTH_PRIVATE_KEY (no client)", async () => {
    const _csrf = await csrf();
    app.locals.blueskyClientFor = null;
    expect((await disconnect({ _csrf })).status).toBe(404);
  });
});

describe("without BLUESKY_OAUTH_PRIVATE_KEY, outside production", () => {
  // What app.js builds without a key when NODE_ENV isn't production, over the fake network
  beforeEach(() => {
    app.locals.blueskyClientFor = blueskyClientFactory({
      key: null,
      production: false,
      store: {
        stateStore: (userId) => userStore(states, userId),
        sessionStore: (userId) => userStore(oauthSessions, userId),
        requestLock: async (name, fn) => fn(),
      },
      buildClient: (options) =>
        buildClient({ ...options, safeFetch: network.safeFetch, resolveTxt }),
    });
  });

  const pageAt = async (host) => {
    const page = await request(as()).get("/settings").set("Host", host);
    expect(page.status).toBe(200);
    return page.text;
  };
  const connectAt = async (host) => {
    const _csrf = (await pageAt(host)).match(/name="_csrf" value="([\w-]+)"/)[1];
    return request(as())
      .post("/settings/bluesky/connect")
      .set("Host", host)
      .type("form")
      .send({ _csrf, handle: "alice.example.com" });
  };

  it("is what the real app.js has in tests (NODE_ENV=test, no key)", () => {
    expect(realLocals.clientFor).toBeTypeOf("function");
    expect(realLocals.clientFor.offers("http://127.0.0.1:3000")).toBe(true);
    expect(realLocals.clientFor.offers("https://homepost.example")).toBe(false);
  });

  it.each(["127.0.0.1:3000", "[::1]:3000"])(
    "offers Bluesky on %s and connects through the loopback client",
    async (host) => {
      const html = await pageAt(host);
      expect(html).toContain("Connect Bluesky");
      expect(html).not.toContain('id="bluesky-hint"');

      const res = await connectAt(host);
      expect(res.headers.location).toMatch(/^https:\/\/auth\.example\.com\/oauth\/authorize\?/);
      const { form } = par();
      expect(new URL(form.client_id).origin).toBe("http://localhost");
      expect(form.redirect_uri).toBe(`http://${host}/oauth/bluesky/callback`);
      expect(form).not.toHaveProperty("client_assertion"); //no key, no client authentication

      const done = await request(as())
        .get(
          `/oauth/bluesky/callback?${new URLSearchParams({ code: DID, state: form.state, iss: ISSUER })}`,
        )
        .set("Host", host);
      expect(done.headers.location).toBe("/settings?bluesky=connected");
      expect(oauthSessions.has(`1:${DID}`)).toBe(true);
    },
  );

  it("stays hidden on a host that isn't loopback", async () => {
    const host = "homepost.example";
    const html = await pageAt(host);
    expect(html).not.toContain("Bluesky");
    expect((await connectAt(host)).status).toBe(404);
    const cb = await request(as()).get("/oauth/bluesky/callback?code=x&state=y").set("Host", host);
    expect(cb.status).toBe(404);
    expect(network.calls).toHaveLength(0);
  });

  it.each(["client-metadata.json", "jwks.json"])("still serves no %s", async (file) => {
    const res = await request(app).get(`/oauth/bluesky/${file}`).set("Host", HOST);
    expect(res.status).toBe(404);
  });

  it("says on localhost to open 127.0.0.1 instead, with no connect form", async () => {
    const html = await pageAt("localhost:3000");
    expect(html).toContain('id="bluesky-hint"');
    expect(html).toContain('href="http://127.0.0.1:3000/settings"');
    expect(html).not.toContain("/settings/bluesky/connect");
    expect((await connectAt("localhost:3000")).status).toBe(404);
  });

  it("shows no hint on localhost in production", async () => {
    const env = app.get("env");
    app.set("env", "production");
    try {
      expect(await pageAt("localhost:3000")).not.toContain("bluesky-hint");
    } finally {
      app.set("env", env);
    }
  });
});

describe("with a key on localhost", () => {
  it("says to open 127.0.0.1, where the loopback client's callback lands", async () => {
    const page = await request(as()).get("/settings").set("Host", "localhost:3000");
    expect(page.text).toContain('href="http://127.0.0.1:3000/settings"');
    expect(page.text).not.toContain("/settings/bluesky/connect");
  });
});
