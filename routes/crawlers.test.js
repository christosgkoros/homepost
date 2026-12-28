import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const createError = require("http-errors");
const request = require("supertest");
const { createCrawlersRouter } = require("./crawlers");
const { createLimiters, LIMITS } = require("../util/rateLimit");

// The router as app.js mounts it: no session middleware anywhere
function buildApp(config, limiters) {
  const app = express();
  app.set("trust proxy", 1);
  app.set("views", path.join(import.meta.dirname, "..", "views"));
  app.set("view engine", "pug");
  app.use(createCrawlersRouter({ config, limiters }));
  app.use((req, res, next) => next(createError(404)));
  // eslint-disable-next-line no-unused-vars -- Express spots error handlers by their four parameters
  app.use((err, req, res, next) => res.status(err.status || 500).send("error"));
  return app;
}

const withUrl = { public_url: "https://homepost.site" };
const withoutUrl = { public_url: "" };

describe("GET /robots.txt", () => {
  it("allows crawling, disallows the signed-in paths and names the sitemap", async () => {
    const res = await request(buildApp(withUrl)).get("/robots.txt");
    expect(res.status).toBe(200);
    expect(res.type).toBe("text/plain");
    expect(res.headers["set-cookie"]).toBeUndefined();
    const lines = res.text.split("\n");
    expect(lines).toContain("User-agent: *");
    expect(lines).toContain("Allow: /");
    for (const path of [
      "/settings",
      "/setup",
      "/account",
      "/auth",
      "/mastodon",
      "/openrouter",
      "/share",
      "/oauth",
      "/webhooks",
    ]) {
      expect(lines).toContain(`Disallow: ${path}`);
    }
    for (const page of ["/privacy", "/terms", "/login"]) {
      expect(lines).not.toContain(`Disallow: ${page}`);
    }
    expect(lines).toContain("Sitemap: https://homepost.site/sitemap.xml");
  });

  it("has no Sitemap line without PUBLIC_URL", async () => {
    const res = await request(buildApp(withoutUrl)).get("/robots.txt");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Disallow: /settings");
    expect(res.text).not.toContain("Sitemap:");
  });
});

describe("GET /sitemap.xml", () => {
  it("lists the public pages on PUBLIC_URL", async () => {
    const res = await request(buildApp(withUrl)).get("/sitemap.xml");
    expect(res.status).toBe(200);
    expect(res.type).toBe("application/xml");
    expect(res.text).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        "  <url><loc>https://homepost.site/</loc></url>",
        "  <url><loc>https://homepost.site/privacy</loc></url>",
        "  <url><loc>https://homepost.site/terms</loc></url>",
        "</urlset>",
        "",
      ].join("\n"),
    );
  });

  it("is a 404 without PUBLIC_URL", async () => {
    const res = await request(buildApp(withoutUrl)).get("/sitemap.xml");
    expect(res.status).toBe(404);
  });
});

describe("rate limit", () => {
  it("goes through the page limiter", async () => {
    const limiters = createLimiters({ ...LIMITS, pages: { windowMs: 60_000, limit: 2 } });
    const app = buildApp(withUrl, limiters);
    expect((await request(app).get("/robots.txt")).status).toBe(200);
    expect((await request(app).get("/sitemap.xml")).status).toBe(200);
    expect((await request(app).get("/robots.txt")).status).toBe(429);
  });
});
