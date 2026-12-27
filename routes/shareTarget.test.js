import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const request = require("supertest");

const config = require("../config");
config.express_session_secret = "test-secret";
const app = require("../app");

describe("GET /sw.js", () => {
  it("serves the service worker as JavaScript that is revalidated on every load", async () => {
    const res = await request(app).get("/sw.js");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/javascript/);
    expect(res.headers["cache-control"]).toBe("no-cache");
    const source = readFileSync(new URL("../public/javascripts/sw.js", import.meta.url), "utf8");
    expect(res.text).toBe(source);
    //no session is started for it
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("has the security headers, whose policy covers the worker", async () => {
    const res = await request(app).get("/sw.js");
    const csp = res.headers["content-security-policy"];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/worker-src|child-src/);
  });
});

describe("POST /share that reaches the server", () => {
  it("redirects to the composer to share again, without a CSRF token or a session", async () => {
    const res = await request(app)
      .post("/share")
      .field("text", "Look at this")
      .attach("files", Buffer.from("not really a photo"), {
        filename: "a.png",
        contentType: "image/png",
      });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe("/?share=reopen");
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("is answered before the body parsers", async () => {
    //a body express.urlencoded would refuse as too large is never looked at
    const res = await request(app)
      .post("/share")
      .type("form")
      .send({ text: "x".repeat(200_000) });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe("/?share=reopen");
  });
});
