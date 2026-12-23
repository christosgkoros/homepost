import crypto from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("express");
const request = require("supertest");
const { createWebhookRouter, verifySignature } = require("./webhooks");
const { LIMITS, createLimiters } = require("../util/rateLimit");

const SECRET = "webhook-secret";

const sign = (body, secret = SECRET) =>
  `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;

function buildApp({ secret = SECRET, limiter } = {}) {
  const settings = { clearInstallation: vi.fn(async () => {}), removeRepos: vi.fn(async () => {}) };
  const app = express();
  app.use("/webhooks", createWebhookRouter({ secret, settings, limiter }));
  // A body parser after the router, as in app.js, must not get in the way
  app.use(express.json());
  return { app, settings };
}

// Sends a payload shaped like GitHub's, signed unless a signature is given
function deliver(app, event, payload, { signature } = {}) {
  const body = JSON.stringify(payload);
  return request(app)
    .post("/webhooks/github")
    .set("Content-Type", "application/json")
    .set("X-GitHub-Event", event)
    .set("X-GitHub-Delivery", "72d3162e-cc78-11e3-81ab-4c9367dc0958")
    .set("X-Hub-Signature-256", signature ?? sign(body))
    .send(body);
}

const installation = (action) => ({
  action,
  installation: { id: 99, account: { login: "mona", id: 42, type: "User" } },
  sender: { login: "mona", id: 42 },
});

describe("verifySignature", () => {
  const body = Buffer.from('{"zen":"Keep it simple."}');

  it("accepts the HMAC of the raw body", () => {
    expect(verifySignature(SECRET, body, sign(body))).toBe(true);
  });

  it("rejects a wrong, short, missing or unprefixed signature, or no secret", () => {
    expect(verifySignature(SECRET, body, sign(body, "other"))).toBe(false);
    expect(verifySignature(SECRET, body, "sha256=abc")).toBe(false);
    expect(verifySignature(SECRET, body, undefined)).toBe(false);
    expect(verifySignature(SECRET, body, sign(body).slice("sha256=".length))).toBe(false);
    expect(verifySignature("", body, sign(body, ""))).toBe(false);
    expect(verifySignature(SECRET, {}, sign(body))).toBe(false);
  });
});

describe("POST /webhooks/github", () => {
  it("accepts a validly signed delivery", async () => {
    const { app } = buildApp();
    const res = await deliver(app, "ping", { zen: "Keep it simple.", hook_id: 1 });
    expect(res.status).toBe(204);
  });

  it("rejects an invalid signature with 401 and does nothing", async () => {
    const { app, settings } = buildApp();
    const res = await deliver(app, "installation", installation("deleted"), {
      signature: sign("something else"),
    });
    expect(res.status).toBe(401);
    expect(settings.clearInstallation).not.toHaveBeenCalled();
  });

  it("rejects a missing signature with 401", async () => {
    const { app } = buildApp();
    const res = await request(app)
      .post("/webhooks/github")
      .set("X-GitHub-Event", "installation")
      .send(installation("deleted"));
    expect(res.status).toBe(401);
  });

  it("checks the raw bytes, not re-serialized JSON", async () => {
    const { app } = buildApp();
    const body = '{ "zen" : "spaced out" }';
    const reserialized = JSON.stringify(JSON.parse(body));
    const res = await request(app)
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "ping")
      .set("X-Hub-Signature-256", sign(reserialized))
      .send(body);
    expect(res.status).toBe(401);
  });

  it("rejects everything with 401 when no secret is configured", async () => {
    const { app } = buildApp({ secret: undefined });
    const body = JSON.stringify(installation("deleted"));
    const res = await deliver(app, "installation", installation("deleted"), {
      signature: sign(body, ""),
    });
    expect(res.status).toBe(401);
  });

  it("answers 400 to a signed body that isn't JSON", async () => {
    const { app } = buildApp();
    const res = await request(app)
      .post("/webhooks/github")
      .set("Content-Type", "application/json")
      .set("X-Hub-Signature-256", sign("not json"))
      .send("not json");
    expect(res.status).toBe(400);
  });

  it("clears the installation when the App is uninstalled", async () => {
    const { app, settings } = buildApp();
    expect((await deliver(app, "installation", installation("deleted"))).status).toBe(204);
    expect(settings.clearInstallation).toHaveBeenCalledWith("99");
  });

  it("clears the installation when the App is suspended", async () => {
    const { app, settings } = buildApp();
    expect((await deliver(app, "installation", installation("suspend"))).status).toBe(204);
    expect(settings.clearInstallation).toHaveBeenCalledWith("99");
  });

  it("forgets removed repos", async () => {
    const { app, settings } = buildApp();
    const res = await deliver(app, "installation_repositories", {
      action: "removed",
      installation: { id: 99 },
      repository_selection: "selected",
      repositories_added: [],
      repositories_removed: [
        { id: 7, full_name: "mona/blog" },
        { id: 8, full_name: "mona/other" },
      ],
    });
    expect(res.status).toBe(204);
    expect(settings.removeRepos).toHaveBeenCalledWith("99", [7, 8]);
  });

  it("ignores other events and actions", async () => {
    const { app, settings } = buildApp();
    await deliver(app, "installation", installation("created"));
    await deliver(app, "installation", installation("unsuspend"));
    await deliver(app, "installation_repositories", {
      action: "added",
      installation: { id: 99 },
      repositories_added: [{ id: 9 }],
      repositories_removed: [],
    });
    expect((await deliver(app, "push", { installation: { id: 99 } })).status).toBe(204);
    expect(settings.clearInstallation).not.toHaveBeenCalled();
    expect(settings.removeRepos).not.toHaveBeenCalled();
  });
});

describe("POST /webhooks/github rate limit", () => {
  const smallLimiter = () =>
    createLimiters({ ...LIMITS, webhooks: { windowMs: 60_000, limit: 2 } }).webhooks;

  it("still handles signed deliveries under the limit", async () => {
    const { app, settings } = buildApp({ limiter: smallLimiter() });
    expect((await deliver(app, "ping", { zen: "hi" })).status).toBe(204);
    expect((await deliver(app, "installation", installation("deleted"))).status).toBe(204);
    expect(settings.clearInstallation).toHaveBeenCalledWith("99");
  });

  it("answers a bare 429 over the limit, before the signature is checked", async () => {
    const { app, settings } = buildApp({ limiter: smallLimiter() });
    await deliver(app, "ping", { zen: "one" });
    await deliver(app, "ping", { zen: "two" });

    // A validly signed delivery is not handled
    const signed = await deliver(app, "installation", installation("deleted"));
    expect(signed.status).toBe(429);
    expect(signed.text).toBe("");
    expect(settings.clearInstallation).not.toHaveBeenCalled();

    // A badly signed one gets 429, not 401: the limiter runs first
    const unsigned = await deliver(app, "ping", { zen: "three" }, { signature: "sha256=abc" });
    expect(unsigned.status).toBe(429);
  });

  it("limits before the body is parsed", async () => {
    const { app } = buildApp({ limiter: smallLimiter() });
    // Over 1 MB: express.raw would answer 413 if it ran first
    const tooBig = { zen: "x".repeat(1024 * 1024 + 1) };
    expect((await deliver(app, "ping", tooBig)).status).toBe(413);
    expect((await deliver(app, "ping", tooBig)).status).toBe(413);
    expect((await deliver(app, "ping", tooBig)).status).toBe(429);
  });

  it("uses the shared webhooks limit by default: 120 per 15 minutes", () => {
    expect(LIMITS.webhooks).toEqual({ windowMs: 15 * 60 * 1000, limit: 120 });
  });
});
