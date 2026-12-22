import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const request = require("supertest");
const { JoseKey } = require("@atproto/oauth-client-node");

// The real app.js with a Bluesky key: the documents are served before sessions, sign-in and
// CSRF, and app.locals.blueskyClientFor builds a client per user.
const jwk = { ...(await JoseKey.generate(["ES256"], "bluesky-1")).privateJwk };
delete jwk.key_ops;
const config = require("../config");
config.express_session_secret = "test-secret";
config.database_url = "postgres://test:test@127.0.0.1:1/unused"; //never connected
config.bluesky_oauth_private_key = JSON.stringify(jwk);
const app = require("../app");

describe("app.js with BLUESKY_OAUTH_PRIVATE_KEY", () => {
  it("serves the metadata signed out, without starting a session", async () => {
    const res = await request(app)
      .get("/oauth/bluesky/client-metadata.json")
      .set("Host", "homepost.example")
      .set("X-Forwarded-Proto", "https");
    expect(res.status).toBe(200);
    expect(res.body.client_id).toBe("https://homepost.example/oauth/bluesky/client-metadata.json");
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("serves the public key only", async () => {
    const res = await request(app).get("/oauth/bluesky/jwks.json");
    expect(res.status).toBe(200);
    expect(res.body.keys[0].kid).toBe("bluesky-1");
    expect(res.body.keys[0]).not.toHaveProperty("d");
    expect(JSON.stringify(res.body)).not.toContain(jwk.d);
  });

  it("builds a client per user from the stores in db/bluesky.js", async () => {
    const client = await app.locals.blueskyClientFor("1", "https://homepost.example");
    expect(client.clientMetadata.jwks_uri).toBe("https://homepost.example/oauth/bluesky/jwks.json");
  });
});
