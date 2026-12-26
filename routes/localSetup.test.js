import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const express = require("express");
const session = require("express-session");
const request = require("supertest");
const { createLocalSetupRouter } = require("./localSetup");

const CONVERSION = {
  id: 123,
  slug: "homepost-laptop",
  client_id: "Iv1.abc",
  client_secret: "client-secret-value",
  webhook_secret: null,
  pem: "-----BEGIN RSA PRIVATE KEY-----\nkey\n-----END RSA PRIVATE KEY-----\n",
  owner: { login: "Mona" },
};

let dataDir;
beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "homepost-local-setup-"));
});
afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function build(overrides = {}, fetch = vi.fn()) {
  const config = {
    production: false,
    data_dir: dataDir,
    public_url: "",
    github_allowed_logins: [],
    ...overrides,
  };
  const app = express();
  app.set("views", path.join(import.meta.dirname, "..", "views"));
  app.set("view engine", "pug");
  app.use(session({ secret: "test", resave: false, saveUninitialized: false }));
  app.use(createLocalSetupRouter({ config, fetch }));
  app.get("/health", (req, res) => res.send("ok"));
  app.get("/login", (req, res) => res.send("login page"));
  app.use((req, res) => res.status(404).send("not found"));
  return { app, config, fetch };
}

// The manifest and state from the /setup/local page
async function startFlow(agent) {
  const res = await agent.get("/setup/local").expect(200);
  const action = res.text.match(/<form[^>]*action="([^"]+)"/)[1].replace(/&amp;/g, "&");
  const manifest = res.text.match(/name="manifest" value="([^"]+)"/)[1].replace(/&quot;/g, '"');
  return {
    action,
    state: new URL(action).searchParams.get("state"),
    manifest: JSON.parse(manifest),
  };
}

describe("the redirect to /setup/local", () => {
  it("sends every page there while no App is configured, except /health", async () => {
    const { app } = build();
    for (const page of ["/", "/login", "/settings", "/setup", "/healthz"]) {
      await request(app).get(page).expect(302).expect("Location", "/setup/local");
    }
    await request(app).get("/health").expect(200, "ok");
  });

  it("stops once an App is configured, and the page itself goes home", async () => {
    const { app } = build({ github_app_id: "9" });
    await request(app).get("/login").expect(200, "login page");
    await request(app).get("/setup/local").expect(302).expect("Location", "/");
  });

  it("never happens in production, where the flow is 404 and the data folder untouched", async () => {
    const { app, fetch } = build({ production: true });
    await request(app).get("/login").expect(200, "login page");
    await request(app).get("/setup/local").expect(404);
    await request(app).get("/setup/local/callback?code=c&state=s").expect(404);
    expect(fetch).not.toHaveBeenCalled();
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });
});

describe("/setup/local", () => {
  it("posts the manifest to GitHub with a one-time state, origin from the request", async () => {
    const { app } = build();
    const { action, state, manifest } = await startFlow(request.agent(app));
    expect(action.startsWith("https://github.com/settings/apps/new?state=")).toBe(true);
    expect(state).toMatch(/^[\w-]{43}$/);
    expect(manifest.redirect_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/setup\/local\/callback$/);
  });

  it("uses PUBLIC_URL for the manifest's addresses when it is set", async () => {
    const { app } = build({ public_url: "https://notes.example" });
    const { manifest } = await startFlow(request.agent(app));
    expect(manifest).toMatchObject({
      url: "https://notes.example",
      callback_urls: ["https://notes.example/auth/github/callback"],
      setup_url: "https://notes.example/setup/github",
      redirect_url: "https://notes.example/setup/local/callback",
    });
  });
});

describe("/setup/local/callback", () => {
  it("refuses a missing or wrong state without calling GitHub", async () => {
    const { app, fetch } = build();
    const agent = request.agent(app);
    await agent.get("/setup/local/callback?code=c").expect(403);
    await startFlow(agent);
    await agent.get("/setup/local/callback?code=c&state=wrong").expect(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("saves the App (0600), uses it at once and sends the user to install it", async () => {
    const log = vi.spyOn(console, "log");
    const error = vi.spyOn(console, "error");
    const fetch = vi.fn(async () => Response.json(CONVERSION, { status: 201 }));
    const { app, config } = build({}, fetch);
    const agent = request.agent(app);
    const { state } = await startFlow(agent);
    const res = await agent.get(`/setup/local/callback?code=the-code&state=${state}`).expect(302);
    expect(res.headers.location).toBe("https://github.com/apps/homepost-laptop/installations/new");
    expect(fetch.mock.calls[0][0]).toBe(
      "https://api.github.com/app-manifests/the-code/conversions",
    );

    const file = path.join(dataDir, "github-app.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(saved).toMatchObject({ id: "123", owner_login: "Mona" });
    expect(saved.callback_url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/github\/callback$/);
    expect(config.github_app_callback_url).toBe(saved.callback_url);
    expect(config).toMatchObject({ github_app_id: "123", github_allowed_logins: ["mona"] });
    const logged = [...log.mock.calls, ...error.mock.calls].flat().join("\n");
    expect(logged).not.toContain("client-secret-value");
    expect(logged).not.toContain("PRIVATE KEY");

    // The state was used up, and pages no longer wait for an App
    await agent.get("/login").expect(200);
  });

  it("saves PUBLIC_URL's callback URL when it is set", async () => {
    const fetch = vi.fn(async () => Response.json(CONVERSION, { status: 201 }));
    const { app } = build({ public_url: "https://laptop.tail1234.ts.net" }, fetch);
    const agent = request.agent(app);
    const { state } = await startFlow(agent);
    await agent.get(`/setup/local/callback?code=the-code&state=${state}`).expect(302);
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "github-app.json"), "utf8"));
    expect(saved.callback_url).toBe("https://laptop.tail1234.ts.net/auth/github/callback");
  });

  it("shows a short message on a GitHub error, without the response body", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = vi.fn(async () => new Response("body-detail-from-github", { status: 422 }));
    const { app } = build({}, fetch);
    const agent = request.agent(app);
    const { state } = await startFlow(agent);
    const res = await agent.get(`/setup/local/callback?code=c&state=${state}`).expect(502);
    expect(res.text).toContain("GitHub didn't create the App. Try again.");
    expect(res.text).not.toContain("body-detail-from-github");
    expect(error.mock.calls.flat().join("\n")).not.toContain("body-detail-from-github");
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });
});
