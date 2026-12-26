import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const request = require("supertest");

const config = require("./config");
config.express_session_secret = "test-secret";
const app = require("./app");

// e2e/server.js adds a sign-in route for the browser tests; the production app has none
describe("the production app", () => {
  it("has no test sign-in route", async () => {
    const res = await request(app).get("/__e2e/sign-in");
    expect(res.status).toBe(404);
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("doesn't load the browser test harness", () => {
    for (const file of ["app.js", "bin/www"]) {
      expect(readFileSync(new URL(file, import.meta.url), "utf8")).not.toMatch(/e2e/);
    }
    expect(Object.keys(require.cache).some((path) => path.includes("/e2e/"))).toBe(false);
  });
});

describe("security headers", () => {
  const expectHeaders = (res) => {
    expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    //the tests don't run in production, so no HSTS
    expect(res.headers["strict-transport-security"]).toBeUndefined();
    expect(res.headers["x-powered-by"]).toBeUndefined();
  };

  it("are on GET /", async () => {
    expectHeaders(await request(app).get("/"));
  });

  it("are on a 404 page", async () => {
    const res = await request(app).get("/no-such-page");
    expect(res.status).toBe(404);
    expectHeaders(res);
  });

  it("are on a static file", async () => {
    const res = await request(app).get("/stylesheets/style.css");
    expect(res.status).toBe(200);
    expectHeaders(res);
  });
});
