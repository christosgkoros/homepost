import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { SCOPE, buildClient } from "./client.js";
import { createBlueskySessions } from "./session.js";
import { blueskyTarget } from "./post.js";

const require = createRequire(import.meta.url);
const { JoseKey } = require("@atproto/oauth-client-node");

// The library's real refresh, nonce and revoke logic against mocked servers: the PLC directory,
// a PDS and an authorization server, all behind a fake safeFetch.
const APP = "https://notes.example";
const CLIENT_METADATA = {
  client_id: `${APP}/oauth/bluesky/client-metadata.json`,
  client_name: "Homepost",
  client_uri: APP,
  redirect_uris: [`${APP}/oauth/bluesky/callback`],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  application_type: "web",
  token_endpoint_auth_method: "private_key_jwt",
  token_endpoint_auth_signing_alg: "ES256",
  dpop_bound_access_tokens: true,
  jwks_uri: `${APP}/oauth/bluesky/jwks.json`,
};
const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const HANDLE = "alice.example.com";
const PDS = "https://pds.example.com";
const ISSUER = "https://auth.example.com";
const USER = "7";

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const tokens = (n, form) =>
  json({
    access_token: `access-${n}`,
    refresh_token: `refresh-${n}`,
    token_type: "DPoP",
    expires_in: 3600,
    scope: SCOPE,
    sub: form.grant_type === "authorization_code" ? form.code : DID,
  });

const jwtPayload = (jwt) => JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());

function fakeNetwork() {
  const net = { calls: [], down: false, refreshes: [], issued: 0 };
  const routes = {
    [`GET https://plc.directory/${encodeURIComponent(DID)}`]: () =>
      json({
        "@context": ["https://www.w3.org/ns/did/v1"],
        id: DID,
        alsoKnownAs: [`at://${HANDLE}`],
        service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS }],
      }),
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
        scopes_supported: ["atproto", "transition:generic"],
        protected_resources: [PDS],
      }),
    [`POST ${ISSUER}/oauth/par`]: () =>
      json({ request_uri: "urn:ietf:params:oauth:request_uri:req-1", expires_in: 300 }, 201),
    [`POST ${ISSUER}/oauth/token`]: (call) => {
      if (call.form.grant_type === "refresh_token") {
        // Each test queues how the next refresh requests are answered
        const answer = net.refreshes.shift();
        if (answer) return answer(call);
      }
      net.issued += 1;
      return tokens(net.issued, call.form);
    },
    [`POST ${ISSUER}/oauth/revoke`]: () => new Response(null, { status: 200 }),
    [`POST ${PDS}/xrpc/com.atproto.repo.createRecord`]: () =>
      json({ uri: `at://${DID}/app.bsky.feed.post/3lpost`, cid: "bafy" }),
  };
  net.safeFetch = vi.fn(async (url, options = {}) => {
    if (net.down) throw new Error("connect ECONNREFUSED");
    const method = options.method || "GET";
    const { origin, pathname } = new URL(url);
    const body = options.body ? Buffer.from(options.body).toString() : "";
    const call = {
      key: `${method} ${origin}${pathname}`,
      headers: Object.fromEntries(new Headers(options.headers || {})),
      body,
      form: Object.fromEntries(new URLSearchParams(body)),
    };
    net.calls.push(call);
    const route = routes[call.key];
    return route ? route(call) : new Response("not found", { status: 404 });
  });
  net.keys = () => net.calls.map((c) => c.key);
  net.tokenCalls = (grant) =>
    net.calls.filter((c) => c.key === `POST ${ISSUER}/oauth/token` && c.form.grant_type === grant);
  return net;
}

const resolveTxt = async (name) => {
  if (name === `_atproto.${HANDLE}`) return [[`did=${DID}`]];
  throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
};

function memoryStore() {
  const map = new Map();
  return {
    map,
    get: async (k) => map.get(k),
    set: async (k, v) => void map.set(k, v),
    del: async (k) => void map.delete(k),
  };
}

// The same stores the real factory hands out: shared across clients, one fresh client per call
async function setup() {
  const network = fakeNetwork();
  const key = await JoseKey.generate(["ES256"], "key-1");
  const states = memoryStore();
  const sessions = memoryStore();
  const clientFor = vi.fn(async (userId) => {
    expect(userId).toBe(USER);
    return buildClient({
      key,
      stateStore: states,
      sessionStore: sessions,
      requestLock: async (_name, fn) => fn(),
      clientMetadata: CLIENT_METADATA,
      safeFetch: network.safeFetch,
      resolveTxt,
    });
  });
  const store = {
    getConnection: vi.fn(async () => (sessions.map.has(DID) ? { did: DID } : null)),
    deleteConnection: vi.fn(async () => {
      sessions.map.clear();
      states.map.clear();
    }),
  };

  // Connect: authorize, then the callback with the state from the PAR request
  const client = await clientFor(USER);
  await client.authorize(HANDLE, { scope: SCOPE });
  const par = network.calls.find((c) => c.key === `POST ${ISSUER}/oauth/par`);
  await client.callback(new URLSearchParams({ code: DID, state: par.form.state, iss: ISSUER }));
  network.calls.length = 0;

  const expire = () => {
    const stored = sessions.map.get(DID);
    stored.tokenSet.expires_at = new Date(Date.now() - 60_000).toISOString();
  };
  return {
    network,
    sessions,
    store,
    clientFor,
    expire,
    ...createBlueskySessions({ clientFor, store }),
  };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("global fetch called");
    }),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("createBlueskySessions", () => {
  it("needs a client factory and a store", () => {
    expect(() => createBlueskySessions({ store: {} })).toThrow(TypeError);
    expect(() => createBlueskySessions({ clientFor: () => {} })).toThrow(TypeError);
  });
});

describe("getBlueskySession", () => {
  it("returns null without a connection, and builds no client", async () => {
    const clientFor = vi.fn();
    const store = { getConnection: async () => null };
    const { getBlueskySession } = createBlueskySessions({ clientFor, store });
    expect(await getBlueskySession(USER, APP)).toBeNull();
    expect(clientFor).not.toHaveBeenCalled();
  });

  it("restores a session whose token is still valid without refreshing it", async () => {
    const { getBlueskySession, network, sessions } = await setup();
    const session = await getBlueskySession(USER, APP);
    expect(session.did).toBe(DID);
    expect(network.tokenCalls("refresh_token")).toHaveLength(0);
    expect(sessions.map.get(DID).tokenSet.access_token).toBe("access-1");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("refreshes an expired access token and stores the new one", async () => {
    const { getBlueskySession, network, sessions, expire } = await setup();
    expire();
    const session = await getBlueskySession(USER, APP);
    expect(session.did).toBe(DID);
    const [refresh] = network.tokenCalls("refresh_token");
    expect(refresh.form.refresh_token).toBe("refresh-1");
    expect(sessions.map.get(DID).tokenSet).toMatchObject({
      access_token: "access-2",
      refresh_token: "refresh-2",
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("retries a refresh once with the server's DPoP nonce", async () => {
    const { getBlueskySession, network, sessions, expire } = await setup();
    network.refreshes.push(() =>
      json({ error: "use_dpop_nonce" }, 400, { "DPoP-Nonce": "nonce-abc" }),
    );
    expire();
    expect((await getBlueskySession(USER, APP)).did).toBe(DID);
    const refreshes = network.tokenCalls("refresh_token");
    expect(refreshes).toHaveLength(2);
    expect(jwtPayload(refreshes[0].headers.dpop).nonce).toBeUndefined();
    expect(jwtPayload(refreshes[1].headers.dpop).nonce).toBe("nonce-abc");
    expect(sessions.map.get(DID).tokenSet.access_token).toBe("access-2");
  });

  it("removes the connection and returns null when the grant was revoked", async () => {
    const { getBlueskySession, network, sessions, store, expire } = await setup();
    network.refreshes.push(() =>
      json({ error: "invalid_grant", error_description: "refresh token revoked" }, 400),
    );
    expire();
    expect(await getBlueskySession(USER, APP)).toBeNull();
    expect(network.tokenCalls("refresh_token")).toHaveLength(1);
    expect(store.deleteConnection).toHaveBeenCalledWith(USER);
    expect(sessions.map.size).toBe(0);
  });

  it("keeps the connection and throws when the server can't be reached", async () => {
    const { getBlueskySession, network, sessions, store, expire } = await setup();
    expire();
    network.down = true;
    await expect(getBlueskySession(USER, APP)).rejects.toThrow();
    expect(store.deleteConnection).not.toHaveBeenCalled();
    expect(sessions.map.has(DID)).toBe(true);
  });
});

describe("posting through a session (util/bluesky/post.js)", () => {
  const note = { title: "Hello", note: "A note", date: new Date("2026-12-22T10:00:00Z") };
  const LINK = "https://blog.example/notes/hello/";
  const target = ({ getBlueskySession }) =>
    blueskyTarget({ getSession: () => getBlueskySession(USER, APP) });
  const createRecordCalls = (network) =>
    network.calls.filter((c) => c.key === `POST ${PDS}/xrpc/com.atproto.repo.createRecord`);

  it("refreshes an expired token, then creates the record with the new DPoP-bound token", async () => {
    const ctx = await setup();
    ctx.expire();

    const url = await target(ctx).post(note, LINK);

    expect(url).toBe(`https://bsky.app/profile/${encodeURIComponent(DID)}/post/3lpost`);
    const keys = ctx.network.keys();
    const refreshAt = keys.indexOf(`POST ${ISSUER}/oauth/token`);
    const postAt = keys.indexOf(`POST ${PDS}/xrpc/com.atproto.repo.createRecord`);
    expect(refreshAt).toBeGreaterThanOrEqual(0);
    expect(refreshAt).toBeLessThan(postAt);
    const [call] = createRecordCalls(ctx.network);
    expect(call.headers.authorization).toBe("DPoP access-2");
    expect(jwtPayload(call.headers.dpop).htu).toBe(`${PDS}/xrpc/com.atproto.repo.createRecord`);
    const body = JSON.parse(call.body);
    expect(body.repo).toBe(DID);
    expect(body.collection).toBe("app.bsky.feed.post");
    expect(body.record.embed.external.uri).toBe(LINK);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("asks the user to reconnect when the grant was revoked, and posts nothing", async () => {
    const ctx = await setup();
    ctx.network.refreshes.push(() => json({ error: "invalid_grant" }, 400));
    ctx.expire();

    await expect(target(ctx).post(note, LINK)).rejects.toThrow("Reconnect Bluesky");
    expect(createRecordCalls(ctx.network)).toHaveLength(0);
    expect(ctx.store.deleteConnection).toHaveBeenCalledWith(USER);
  });
});

describe("disconnectBluesky", () => {
  it("revokes the token at the authorization server, then deletes the connection", async () => {
    const { disconnectBluesky, network, sessions, store } = await setup();
    expect(await disconnectBluesky(USER, APP)).toBe(true);
    const revoke = network.calls.find((c) => c.key === `POST ${ISSUER}/oauth/revoke`);
    expect(revoke.form.token).toBe("access-1");
    expect(store.deleteConnection).toHaveBeenCalledWith(USER);
    expect(sessions.map.size).toBe(0);
  });

  it("still deletes the connection when revoking fails", async () => {
    const { disconnectBluesky, network, sessions, store } = await setup();
    network.down = true;
    expect(await disconnectBluesky(USER, APP)).toBe(true);
    expect(network.keys()).not.toContain(`POST ${ISSUER}/oauth/revoke`);
    expect(store.deleteConnection).toHaveBeenCalledWith(USER);
    expect(sessions.map.size).toBe(0);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Bluesky token revocation failed for user 7"),
    );
  });

  it("still deletes the connection when the client can't be built", async () => {
    const store = {
      getConnection: async () => ({ did: DID }),
      deleteConnection: vi.fn(async () => {}),
    };
    const clientFor = async () => {
      throw new Error("key failed to load");
    };
    const { disconnectBluesky } = createBlueskySessions({ clientFor, store });
    expect(await disconnectBluesky(USER, APP)).toBe(true);
    expect(store.deleteConnection).toHaveBeenCalledWith(USER);
  });

  it("does nothing without a connection", async () => {
    const store = { getConnection: async () => null, deleteConnection: vi.fn() };
    const clientFor = vi.fn();
    const { disconnectBluesky } = createBlueskySessions({ clientFor, store });
    expect(await disconnectBluesky(USER, APP)).toBe(false);
    expect(clientFor).not.toHaveBeenCalled();
    expect(store.deleteConnection).not.toHaveBeenCalled();
  });
});
