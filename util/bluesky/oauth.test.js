import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import {
  clientMetadata,
  createClientFactory,
  loadKey,
  loopbackClientMetadata,
  parsePrivateKey,
  publicJwks,
  webClientMetadata,
} from "./oauth.js";
import { SCOPE, buildClient } from "./client.js";

const require = createRequire(import.meta.url);
const { JoseKey } = require("@atproto/oauth-client-node");

const PRIVATE_MEMBERS = ["d", "p", "q", "dp", "dq", "qi"];

const generateJwk = async (kid = "bluesky-1") => {
  const jwk = { ...(await JoseKey.generate(["ES256"], kid)).privateJwk };
  delete jwk.key_ops;
  return jwk;
};

describe("parsePrivateKey", () => {
  it("is null without a key", () => {
    expect(parsePrivateKey("")).toBeNull();
    expect(parsePrivateKey(undefined)).toBeNull();
    expect(parsePrivateKey("  ")).toBeNull();
  });

  it("reads a private ES256 JWK", async () => {
    const jwk = await generateJwk();
    expect(parsePrivateKey(JSON.stringify(jwk))).toEqual(jwk);
  });

  it("refuses malformed, public, non-P-256 or kid-less keys without echoing them", async () => {
    const jwk = await generateJwk();
    const { d, ...publicOnly } = jwk;
    const { kid, ...noKid } = jwk;
    expect(d && kid).toBeTruthy();
    for (const bad of [
      "-----BEGIN PRIVATE KEY-----",
      "not json",
      JSON.stringify(publicOnly),
      JSON.stringify({ ...jwk, crv: "P-384" }),
      JSON.stringify({ kty: "RSA", d: "x", kid: "k" }),
      JSON.stringify(noKid),
    ]) {
      expect(() => parsePrivateKey(bad)).toThrow(/BLUESKY_OAUTH_PRIVATE_KEY/);
      try {
        parsePrivateKey(bad);
      } catch (err) {
        expect(err.message).not.toContain(jwk.d);
      }
    }
  });
});

describe("publicJwks", () => {
  it("serves only the public key", async () => {
    const key = await loadKey(await generateJwk());
    const { keys } = publicJwks(key);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ kty: "EC", crv: "P-256", kid: "bluesky-1" });
    expect(keys[0].x).toBeTruthy();
    for (const member of PRIVATE_MEMBERS) expect(keys[0]).not.toHaveProperty(member);
  });
});

describe("client metadata", () => {
  const ORIGIN = "https://homepost.example";

  it("describes the confidential web client at its own URL", () => {
    expect(webClientMetadata(ORIGIN)).toMatchObject({
      client_id: `${ORIGIN}/oauth/bluesky/client-metadata.json`,
      client_uri: ORIGIN,
      redirect_uris: [`${ORIGIN}/oauth/bluesky/callback`],
      jwks_uri: `${ORIGIN}/oauth/bluesky/jwks.json`,
      dpop_bound_access_tokens: true,
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_signing_alg: "ES256",
      application_type: "web",
      scope: SCOPE,
    });
    expect(clientMetadata(ORIGIN)).toEqual(webClientMetadata(ORIGIN));
  });

  it.each(["http://localhost:3000", "http://127.0.0.1:3000"])(
    "uses atproto's loopback client on %s",
    (origin) => {
      const metadata = clientMetadata(origin);
      expect(metadata).toEqual(loopbackClientMetadata(origin));
      const redirect = "http://127.0.0.1:3000/oauth/bluesky/callback";
      expect(metadata.redirect_uris).toEqual([redirect]);
      expect(metadata.token_endpoint_auth_method).toBe("none");
      const clientId = new URL(metadata.client_id);
      expect(clientId.origin).toBe("http://localhost");
      expect(clientId.searchParams.get("redirect_uri")).toBe(redirect);
      expect(clientId.searchParams.get("scope")).toBe(SCOPE);
    },
  );
});

describe("createClientFactory", () => {
  const memoryStore = () => ({ get: async () => {}, set: async () => {}, del: async () => {} });

  function fakeStore() {
    const requestLock = async (_name, fn) => fn();
    return {
      stateStore: vi.fn(() => memoryStore()),
      sessionStore: vi.fn(() => memoryStore()),
      requestLock,
    };
  }

  it("builds a client bound to the given user's stores and the shared lock", async () => {
    const store = fakeStore();
    const build = vi.fn(async (options) => options);
    const key = loadKey(await generateJwk());
    const blueskyClientFor = createClientFactory({ key, store, buildClient: build });

    const options = await blueskyClientFor(42, "https://homepost.example");
    expect(store.stateStore).toHaveBeenCalledWith(42);
    expect(store.sessionStore).toHaveBeenCalledWith(42);
    expect(options.key).toBe(await key);
    expect(options.requestLock).toBe(store.requestLock);
    expect(options.clientMetadata.client_id).toBe(
      "https://homepost.example/oauth/bluesky/client-metadata.json",
    );
    await expect(blueskyClientFor(undefined, "https://homepost.example")).rejects.toThrow(
      TypeError,
    );
  });

  it.each(["https://homepost.example", "http://127.0.0.1:3000"])(
    "builds a real client the library accepts for %s",
    async (origin) => {
      const key = loadKey(await generateJwk());
      const blueskyClientFor = createClientFactory({ key, store: fakeStore(), buildClient });
      const client = await blueskyClientFor(1, origin);
      expect(client.clientMetadata.client_id).toBe(clientMetadata(origin).client_id);
      expect(client.clientMetadata.scope).toBe(SCOPE);
    },
  );
});
