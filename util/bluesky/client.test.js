import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import {
  SCOPE,
  buildClient,
  createHandleResolver,
  createSafeFetchAdapter,
  isAtprotoDid,
  normaliseHandle,
  supportsScope,
  grantedWithinScope,
} from "./client.js";

const require = createRequire(import.meta.url);
const { JoseKey } = require("@atproto/oauth-client-node");

const APP = "https://notes.example";
const CLIENT_METADATA = {
  client_id: `${APP}/oauth/bluesky/client-metadata.json`,
  client_name: "Homepost",
  client_uri: APP,
  redirect_uris: [`${APP}/bluesky/callback`],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  application_type: "web",
  token_endpoint_auth_method: "private_key_jwt",
  token_endpoint_auth_signing_alg: "ES256",
  dpop_bound_access_tokens: true,
  jwks_uri: `${APP}/oauth/bluesky/jwks.json`,
};

const PLC_DID = "did:plc:abcdefghijklmnopqrstuvwx";
const WEB_DID = "did:web:bob.example.org";
const PDS = "https://pds.example.com";
const ISSUER = "https://auth.example.com";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function didDocument(did, handle) {
  return {
    "@context": ["https://www.w3.org/ns/did/v1"],
    id: did,
    alsoKnownAs: [`at://${handle}`],
    service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS }],
  };
}

// Mocked handle hosts, PLC directory, did:web host, PDS and authorization server, all reached
// only through this fake safeFetch. It records every request it sees.
function fakeNetwork() {
  const calls = [];
  let tokens = 0;
  let sub;
  const routes = {
    "GET https://bob.example.org/.well-known/atproto-did": () => new Response(WEB_DID),
    [`GET https://plc.directory/${encodeURIComponent(PLC_DID)}`]: () =>
      json(didDocument(PLC_DID, "alice.example.com")),
    "GET https://bob.example.org/.well-known/did.json": () =>
      json(didDocument(WEB_DID, "bob.example.org")),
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
    // The authorization code is the account's DID, so the test picks whose tokens come back
    [`POST ${ISSUER}/oauth/token`]: ({ form }) => {
      tokens += 1;
      if (form.grant_type === "authorization_code") sub = form.code;
      return json({
        access_token: `access-${tokens}`,
        refresh_token: `refresh-${tokens}`,
        token_type: "DPoP",
        expires_in: 3600,
        scope: SCOPE,
        sub,
      });
    },
    [`POST ${ISSUER}/oauth/revoke`]: () => new Response(null, { status: 200 }),
  };

  const safeFetch = vi.fn(async (url, options = {}) => {
    const method = options.method || "GET";
    const { origin, pathname } = new URL(url);
    const body = options.body ? Buffer.from(options.body).toString() : "";
    const call = {
      key: `${method} ${origin}${pathname}`,
      headers: options.headers || {},
      form: Object.fromEntries(new URLSearchParams(body)),
    };
    calls.push(call);
    const route = routes[call.key];
    if (!route) return new Response("not found", { status: 404 });
    return route(call);
  });
  return { safeFetch, calls };
}

function memoryStore() {
  const map = new Map();
  return {
    map,
    get: async (k) => map.get(k),
    set: async (k, v) => void map.set(k, v),
    del: async (k) => void map.delete(k),
  };
}

const resolveTxt = vi.fn(async (name) => {
  if (name === "_atproto.alice.example.com") return [["did=", PLC_DID]];
  throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
});

async function makeClient(network, key) {
  const locks = [];
  const client = await buildClient({
    key: key || (await JoseKey.generate(["ES256"], "key-1")).privateJwk,
    stateStore: memoryStore(),
    sessionStore: memoryStore(),
    requestLock: async (name, fn) => {
      locks.push(name);
      return fn();
    },
    clientMetadata: CLIENT_METADATA,
    safeFetch: network.safeFetch,
    resolveTxt,
  });
  return { client, locks };
}

describe("buildClient: every request goes through safeFetch", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input) => {
        throw new Error(`global fetch called for ${input instanceof Request ? input.url : input}`);
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [
      "did:plc",
      "alice.example.com",
      PLC_DID,
      `GET https://plc.directory/${encodeURIComponent(PLC_DID)}`,
    ],
    ["did:web", "bob.example.org", WEB_DID, "GET https://bob.example.org/.well-known/did.json"],
  ])(
    "runs authorize → callback → refresh → revoke for a %s account",
    async (_m, handle, did, didDocKey) => {
      const network = fakeNetwork();
      const { client, locks } = await makeClient(network);

      // Authorize: handle → DID → DID document → PDS metadata → AS metadata → PAR
      const url = await client.authorize(handle);
      expect(url.origin + url.pathname).toBe(`${ISSUER}/oauth/authorize`);
      expect(url.searchParams.get("request_uri")).toBe("urn:ietf:params:oauth:request_uri:req-1");
      expect(url.searchParams.get("client_id")).toBe(CLIENT_METADATA.client_id);

      const par = network.calls.find((c) => c.key === `POST ${ISSUER}/oauth/par`);
      expect(par.form.scope).toBe(SCOPE);
      expect(par.form.code_challenge_method).toBe("S256");
      expect(par.form.client_assertion_type).toBe(
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      );
      expect(par.form.login_hint).toBe(handle);
      expect(par.headers.dpop).toMatch(/^ey/);

      // Callback with the state the client sent in its PAR request
      const { session } = await client.callback(
        new URLSearchParams({ code: did, state: par.form.state, iss: ISSUER }),
      );
      expect(session.did).toBe(did);

      // Refresh, then revoke
      await client.restore(did, true);
      await client.revoke(did);
      await expect(client.restore(did)).rejects.toThrow();

      const keys = network.calls.map((c) => c.key);
      const tokenForms = network.calls
        .filter((c) => c.key === `POST ${ISSUER}/oauth/token`)
        .map((c) => c.form.grant_type);
      expect(tokenForms).toEqual(["authorization_code", "refresh_token"]);
      expect(keys).toEqual(
        expect.arrayContaining([
          didDocKey,
          `GET ${PDS}/.well-known/oauth-protected-resource`,
          `GET ${ISSUER}/.well-known/oauth-authorization-server`,
          `POST ${ISSUER}/oauth/par`,
          `POST ${ISSUER}/oauth/token`,
          `POST ${ISSUER}/oauth/revoke`,
        ]),
      );
      if (did === WEB_DID)
        expect(keys).toContain("GET https://bob.example.org/.well-known/atproto-did");
      else expect(resolveTxt).toHaveBeenCalledWith("_atproto.alice.example.com");
      expect(locks.length).toBeGreaterThan(0);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    },
  );
});

// The state store is private to the client, so read the state back from the PAR request

describe("buildClient", () => {
  it("always uses the post-only scope", async () => {
    const network = fakeNetwork();
    const key = await JoseKey.generate(["ES256"], "key-1");
    const client = await buildClient({
      key,
      stateStore: memoryStore(),
      sessionStore: memoryStore(),
      requestLock: async (_n, fn) => fn(),
      clientMetadata: { ...CLIENT_METADATA, scope: "atproto transition:generic" },
      safeFetch: network.safeFetch,
    });
    expect(client.clientMetadata.scope).toBe(
      "atproto repo:app.bsky.feed.post?action=create blob:image/*",
    );
    expect(client.clientMetadata.scope).not.toContain("transition:");
  });

  it("refuses to build without stores, a lock, metadata or a key", async () => {
    const base = {
      key: { kid: "k" },
      stateStore: memoryStore(),
      sessionStore: memoryStore(),
      requestLock: async (_n, fn) => fn(),
      clientMetadata: CLIENT_METADATA,
    };
    for (const missing of ["key", "stateStore", "sessionStore", "requestLock", "clientMetadata"]) {
      await expect(buildClient({ ...base, [missing]: undefined })).rejects.toThrow(TypeError);
    }
  });
});

describe("createSafeFetchAdapter", () => {
  it("passes fetch(Request) with a streamed body to safeFetch", async () => {
    const safeFetch = vi.fn(async () => new Response("ok"));
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("a=1&"));
        controller.enqueue(new TextEncoder().encode("b=2"));
        controller.close();
      },
    });
    const request = new Request("https://pds.example.com/x?y=1", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", DPoP: "proof" },
      body: stream,
      duplex: "half",
    });
    const response = await createSafeFetchAdapter(safeFetch)(request);
    expect(await response.text()).toBe("ok");
    const [url, options] = safeFetch.mock.calls[0];
    expect(url).toBe("https://pds.example.com/x?y=1");
    expect(options.method).toBe("POST");
    expect(options.headers).toMatchObject({
      "content-type": "application/x-www-form-urlencoded",
      dpop: "proof",
    });
    expect(options.body.toString()).toBe("a=1&b=2");
  });

  it("passes fetch(URL, init) and fetch(string) to safeFetch", async () => {
    const safeFetch = vi.fn(async () => new Response("ok"));
    const adapter = createSafeFetchAdapter(safeFetch);
    await adapter(new URL("https://plc.directory/did:plc:x"), {
      headers: { accept: "application/json" },
      redirect: "error",
    });
    await adapter("https://example.com/a", { method: "post", body: "hello" });
    expect(safeFetch.mock.calls[0]).toEqual([
      "https://plc.directory/did:plc:x",
      { method: "GET", headers: { accept: "application/json" }, body: undefined },
    ]);
    expect(safeFetch.mock.calls[1][1].method).toBe("POST");
    expect(safeFetch.mock.calls[1][1].body.toString()).toBe("hello");
  });

  it("refuses a request whose signal already aborted", async () => {
    const safeFetch = vi.fn();
    const adapter = createSafeFetchAdapter(safeFetch);
    await expect(adapter("https://example.com", { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(safeFetch).not.toHaveBeenCalled();
  });

  it("uses the real safeFetch by default, which refuses plain http", async () => {
    await expect(createSafeFetchAdapter()("http://example.com/")).rejects.toMatchObject({
      code: "bad_url",
    });
  });
});

describe("createHandleResolver", () => {
  it("prefers the DNS TXT record", async () => {
    const safeFetch = vi.fn();
    const resolver = createHandleResolver({
      safeFetch,
      resolveTxt: async () => [["v=spf1"], ["did=", PLC_DID]],
    });
    expect(await resolver.resolve("alice.example.com")).toBe(PLC_DID);
    expect(safeFetch).not.toHaveBeenCalled();
  });

  it("falls back to /.well-known/atproto-did over safeFetch", async () => {
    const safeFetch = vi.fn(async () => new Response(`${WEB_DID}\n`));
    const resolver = createHandleResolver({
      safeFetch,
      resolveTxt: async () => {
        throw new Error("ENODATA");
      },
    });
    expect(await resolver.resolve("bob.example.org")).toBe(WEB_DID);
    expect(safeFetch).toHaveBeenCalledWith(
      "https://bob.example.org/.well-known/atproto-did",
      expect.objectContaining({ maxBytes: 10240 }),
    );
  });

  it("ignores ambiguous TXT records and returns null when nothing resolves", async () => {
    const safeFetch = vi.fn(async () => new Response("not a did"));
    const resolver = createHandleResolver({
      safeFetch,
      resolveTxt: async () => [[`did=${PLC_DID}`], ["did=did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"]],
    });
    expect(await resolver.resolve("x.example.com")).toBeNull();

    const failing = createHandleResolver({
      safeFetch: vi.fn(async () => {
        throw new Error("blocked");
      }),
      resolveTxt: async () => [],
    });
    expect(await failing.resolve("x.example.com")).toBeNull();
  });
});

describe("isAtprotoDid", () => {
  it.each([PLC_DID, WEB_DID, "did:web:example.com%3A8443"])("accepts %s", (did) => {
    expect(isAtprotoDid(did)).toBe(true);
  });
  it.each(["did:plc:short", "did:key:z6Mk", "", "did:web:", null])("refuses %j", (did) => {
    expect(isAtprotoDid(did)).toBe(false);
  });
});

describe("normaliseHandle", () => {
  it.each([
    ["alice.bsky.social", "alice.bsky.social"],
    [" @Alice.Bsky.Social ", "alice.bsky.social"],
    ["my-site.example.co.uk", "my-site.example.co.uk"],
  ])("normalises %j", (input, handle) => {
    expect(normaliseHandle(input)).toBe(handle);
  });
  it.each(["", "alice", "alice.123", "-a.example.com", "a b.example.com", "https://x.com", null])(
    "refuses %j",
    (input) => {
      expect(normaliseHandle(input)).toBeNull();
    },
  );
});

describe("supportsScope", () => {
  it("needs the base atproto scope listed, since servers don't list parameterised ones", () => {
    expect(supportsScope({ scopes_supported: ["atproto", "transition:generic"] })).toBe(true);
    expect(supportsScope({ scopes_supported: ["transition:generic"] })).toBe(false);
    expect(supportsScope({})).toBe(false);
  });
});

describe("grantedWithinScope", () => {
  it("accepts exactly the post-only scope, in any order", () => {
    expect(grantedWithinScope(SCOPE)).toBe(true);
    expect(grantedWithinScope(SCOPE.split(" ").reverse().join(" "))).toBe(true);
  });

  it("accepts a grant without blob uploads (posts go out without photos)", () => {
    expect(grantedWithinScope("atproto repo:app.bsky.feed.post?action=create")).toBe(true);
  });

  it("refuses blob uploads beyond images", () => {
    expect(grantedWithinScope("atproto repo:app.bsky.feed.post?action=create blob:*/*")).toBe(
      false,
    );
  });

  it("refuses anything broader, or without the repo permission", () => {
    expect(grantedWithinScope(`${SCOPE} transition:generic`)).toBe(false);
    expect(grantedWithinScope("atproto transition:generic")).toBe(false);
    expect(grantedWithinScope("atproto")).toBe(false);
    expect(grantedWithinScope("atproto repo:app.bsky.feed.post")).toBe(false);
    expect(grantedWithinScope(undefined)).toBe(false);
  });
});
