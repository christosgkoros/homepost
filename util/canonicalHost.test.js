import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const { canonicalHost } = require("./canonicalHost");

function buildApp(config) {
  const app = express();
  app.set("trust proxy", 1);
  app.use(canonicalHost(config));
  app.get("/health", (req, res) => res.send("ok"));
  app.all("*", (req, res) => res.send(`served ${req.method}`));
  return app;
}

const production = { production: true, public_url: "https://homepost.site" };

describe("canonicalHost", () => {
  it("sends a GET on another host to PUBLIC_URL with a 301, keeping path and query", async () => {
    const app = buildApp(production);
    const res = await request(app).get("/privacy?a=1&b=two").set("Host", "www.homepost.site");
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe("https://homepost.site/privacy?a=1&b=two");
  });

  it("redirects the run.app URL and HEAD requests too", async () => {
    const app = buildApp(production);
    const res = await request(app).head("/").set("Host", "homepost-abc123-ew.a.run.app");
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe("https://homepost.site/");
  });

  it("serves the PUBLIC_URL host as it is, in any case", async () => {
    const app = buildApp(production);
    for (const host of ["homepost.site", "HomePost.Site"]) {
      const res = await request(app).get("/terms").set("Host", host);
      expect(res.status).toBe(200);
      expect(res.text).toBe("served GET");
    }
  });

  it("compares the port too", async () => {
    const app = buildApp({ production: true, public_url: "https://example.com:8443" });
    expect((await request(app).get("/").set("Host", "example.com:8443")).status).toBe(200);
    expect((await request(app).get("/").set("Host", "example.com")).status).toBe(301);
  });

  it("never redirects other methods", async () => {
    const app = buildApp(production);
    for (const method of ["post", "put", "delete", "patch"]) {
      const res = await request(app)[method]("/webhooks/github").set("Host", "www.homepost.site");
      expect(res.status).toBe(200);
      expect(res.text).toBe(`served ${method.toUpperCase()}`);
    }
  });

  it("never redirects /health", async () => {
    const app = buildApp(production);
    const res = await request(app).get("/health").set("Host", "homepost-abc123-ew.a.run.app");
    expect(res.status).toBe(200);
    expect(res.text).toBe("ok");
  });

  it("redirects nothing outside production", async () => {
    const app = buildApp({ production: false, public_url: "https://homepost.site" });
    const res = await request(app).get("/").set("Host", "127.0.0.1:3000");
    expect(res.status).toBe(200);
  });

  it("redirects nothing without PUBLIC_URL", async () => {
    const app = buildApp({ production: true, public_url: "" });
    const res = await request(app).get("/").set("Host", "www.homepost.site");
    expect(res.status).toBe(200);
  });

  it("reads the config on each request", async () => {
    const config = { production: true, public_url: "" };
    const app = buildApp(config);
    expect((await request(app).get("/").set("Host", "www.homepost.site")).status).toBe(200);
    config.public_url = "https://homepost.site";
    expect((await request(app).get("/").set("Host", "www.homepost.site")).status).toBe(301);
  });
});
