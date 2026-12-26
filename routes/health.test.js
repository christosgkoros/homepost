import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const request = require("supertest");

// The real app.js, outside production and with no GitHub App, so every other page waits on
// /setup/local
const config = require("../config");
config.express_session_secret = "test-secret";
config.production = false;
config.github_app_id = "";
const app = require("../app");

afterEach(() => vi.restoreAllMocks());

describe("GET /health", () => {
  it("answers 200 ok, uncached, without starting a session", async () => {
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.text).toBe("ok");
    expect(res.headers["content-type"]).toMatch(/^text\/plain/);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("isn't sent to /setup/local while no GitHub App is configured", async () => {
    await request(app).get("/").expect(302).expect("Location", "/setup/local");
    await request(app).get("/health").expect(200, "ok");
  });

  it("isn't written to the request log", async () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await request(app).get("/health").expect(200);
    await request(app).get("/").expect(302); //logged, so the spy sees the logger's lines
    const lines = write.mock.calls.map(([line]) => String(line));
    expect(lines.some((line) => line.includes("GET /"))).toBe(true);
    expect(lines.some((line) => line.includes("/health"))).toBe(false);
  });

  it("is the only health path: /healthz is gone", async () => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const res = await request(app).get("/healthz");
    expect(res.text).not.toBe("ok");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/setup/local");
  });
});
