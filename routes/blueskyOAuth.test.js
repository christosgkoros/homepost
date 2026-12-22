import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const { JoseKey } = require("@atproto/oauth-client-node");
const { createBlueskyOAuthRouter } = require("./blueskyOAuth");
const { loadKey } = require("../util/bluesky/oauth");
const { SCOPE } = require("../util/bluesky/client");

function buildApp(key) {
  const app = express();
  app.set("trust proxy", 1);
  app.use("/oauth/bluesky", createBlueskyOAuthRouter({ key }));
  app.use((req, res) => res.status(404).send("not found"));
  return app;
}

const withKey = async () => {
  const jwk = { ...(await JoseKey.generate(["ES256"], "bluesky-1")).privateJwk };
  delete jwk.key_ops;
  return buildApp(loadKey(jwk));
};

describe("GET /oauth/bluesky/client-metadata.json", () => {
  it("serves the client metadata for the request host, without signing in", async () => {
    const res = await request(await withKey())
      .get("/oauth/bluesky/client-metadata.json")
      .set("Host", "homepost.example")
      .set("X-Forwarded-Proto", "https");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    const origin = "https://homepost.example";
    expect(res.body).toMatchObject({
      client_id: `${origin}/oauth/bluesky/client-metadata.json`,
      dpop_bound_access_tokens: true,
      token_endpoint_auth_method: "private_key_jwt",
      jwks_uri: `${origin}/oauth/bluesky/jwks.json`,
      redirect_uris: [`${origin}/oauth/bluesky/callback`],
      scope: SCOPE,
    });
    expect(res.body.scope).not.toContain("transition:");
  });
});

describe("GET /oauth/bluesky/jwks.json", () => {
  it("serves only the public key", async () => {
    const res = await request(await withKey()).get("/oauth/bluesky/jwks.json");
    expect(res.status).toBe(200);
    expect(res.body.keys).toHaveLength(1);
    const [jwk] = res.body.keys;
    expect(jwk).toMatchObject({ kty: "EC", crv: "P-256", kid: "bluesky-1" });
    for (const member of ["d", "p", "q", "dp", "dq", "qi"]) expect(jwk).not.toHaveProperty(member);
  });
});

describe("without BLUESKY_OAUTH_PRIVATE_KEY", () => {
  it.each(["/oauth/bluesky/client-metadata.json", "/oauth/bluesky/jwks.json"])(
    "%s is 404",
    async (path) => {
      const res = await request(buildApp(null)).get(path);
      expect(res.status).toBe(404);
    },
  );
});
