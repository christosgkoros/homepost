import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  appSettingsUrl,
  applySavedApp,
  buildManifest,
  callbackMismatch,
  convertManifest,
  rememberCallbackUrl,
  saveApp,
} = require("./localGitHubApp.js");

// What POST /app-manifests/{code}/conversions returns, trimmed
const CONVERSION = {
  id: 123,
  slug: "homepost-laptop",
  client_id: "Iv1.abc",
  client_secret: "client-secret-value",
  webhook_secret: null,
  pem: "-----BEGIN RSA PRIVATE KEY-----\nkey\n-----END RSA PRIVATE KEY-----\n",
  owner: { login: "Mona", id: 42 },
  html_url: "https://github.com/apps/homepost-laptop",
};

const SAVED = {
  id: "123",
  slug: "homepost-laptop",
  client_id: "Iv1.abc",
  client_secret: "client-secret-value",
  webhook_secret: null,
  pem: CONVERSION.pem,
  owner_login: "Mona",
};

describe("buildManifest", () => {
  it("presets an App for this origin with only the access Homepost needs", () => {
    expect(buildManifest({ origin: "http://localhost:3000", hostname: "laptop.local" })).toEqual({
      name: "Homepost (laptop)",
      url: "http://localhost:3000",
      hook_attributes: { url: "http://localhost:3000/webhooks/github", active: false },
      redirect_url: "http://localhost:3000/setup/local/callback",
      callback_urls: ["http://localhost:3000/auth/github/callback"],
      setup_url: "http://localhost:3000/setup/github",
      setup_on_update: true,
      public: false,
      default_permissions: { contents: "write", metadata: "read" },
      default_events: ["installation", "installation_repositories"],
    });
  });

  it("keeps the name within GitHub's 34 characters", () => {
    const { name } = buildManifest({ origin: "http://x", hostname: "a-very-long-machine-name-x" });
    expect(name).toBe("Homepost (a-very-long-machine-nam)");
  });
});

describe("convertManifest", () => {
  it("posts the code to GitHub's fixed conversion URL and keeps only what it needs", async () => {
    const fetch = vi.fn(async () => Response.json(CONVERSION, { status: 201 }));
    expect(await convertManifest({ code: "abc/../x", fetch })).toEqual(SAVED);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://api.github.com/app-manifests/abc%2F..%2Fx/conversions");
    expect(options).toMatchObject({ method: "POST", redirect: "error" });
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses a reply that is too large or missing fields", async () => {
    const huge = { ...CONVERSION, pem: "x".repeat(70 * 1024) };
    await expect(
      convertManifest({ code: "c", fetch: async () => Response.json(huge) }),
    ).rejects.toThrow("could not be read");
    const missing = { ...CONVERSION, pem: undefined };
    await expect(
      convertManifest({ code: "c", fetch: async () => Response.json(missing) }),
    ).rejects.toThrow("missing fields");
  });
});

describe("callbackMismatch", () => {
  const local = "http://127.0.0.1:3000";
  const tailnet = "https://laptop.tail1234.ts.net";
  const configFor = (overrides = {}) => ({
    production: false,
    public_url: "",
    github_app_slug: "homepost-laptop",
    github_app_callback_url: `${local}/auth/github/callback`,
    ...overrides,
  });

  it("is null while the App's callback URL matches PUBLIC_URL, or the request without one", () => {
    expect(callbackMismatch(configFor(), local)).toBeNull();
    const behindTailnet = configFor({
      public_url: tailnet,
      github_app_callback_url: `${tailnet}/auth/github/callback`,
    });
    expect(callbackMismatch(behindTailnet, local)).toBeNull();
  });

  it("names the URL to set and links to the App's settings when PUBLIC_URL changed", () => {
    expect(callbackMismatch(configFor({ public_url: tailnet }), local)).toEqual({
      saved: `${local}/auth/github/callback`,
      expected: `${tailnet}/auth/github/callback`,
      settingsUrl: "https://github.com/settings/apps/homepost-laptop",
    });
  });

  it("is null in production, and when the callback URL isn't known", () => {
    expect(callbackMismatch(configFor({ public_url: tailnet, production: true }), local)).toBe(
      null,
    );
    const unknown = configFor({ public_url: tailnet, github_app_callback_url: "" });
    expect(callbackMismatch(unknown, local)).toBeNull();
  });

  it("escapes the slug in the settings link", () => {
    expect(appSettingsUrl("a/b")).toBe("https://github.com/settings/apps/a%2Fb");
  });
});

describe("saving and applying the App", () => {
  let dataDir;
  const file = () => path.join(dataDir, "github-app.json");
  const freshConfig = (overrides = {}) => ({
    production: false,
    data_dir: dataDir,
    github_allowed_logins: [],
    ...overrides,
  });

  beforeEach(() => {
    dataDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "homepost-app-")), "data");
  });

  afterEach(() => {
    fs.rmSync(path.dirname(dataDir), { recursive: true, force: true });
  });

  it("writes github-app.json with mode 0600, and the next config read uses it", () => {
    saveApp(dataDir, SAVED);
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
    const config = freshConfig();
    expect(applySavedApp(config)).toBe(true);
    expect(config).toMatchObject({
      github_app_id: "123",
      github_app_slug: "homepost-laptop",
      github_app_client_id: "Iv1.abc",
      github_app_client_secret: "client-secret-value",
      github_app_private_key: SAVED.pem,
      github_allowed_logins: ["mona"],
    });
    expect(config.github_app_webhook_secret).toBeUndefined();
  });

  it("lets environment values win", () => {
    saveApp(dataDir, SAVED);
    const withApp = freshConfig({ github_app_id: "9" });
    expect(applySavedApp(withApp)).toBe(false);
    expect(withApp.github_app_slug).toBeUndefined();

    const withLogins = freshConfig({ github_allowed_logins: ["octocat"], github_app_slug: "mine" });
    applySavedApp(withLogins);
    expect(withLogins).toMatchObject({
      github_allowed_logins: ["octocat"],
      github_app_slug: "mine",
    });
  });

  it("does nothing without a file, and never reads one in production", () => {
    expect(applySavedApp(freshConfig())).toBe(false);
    fs.mkdirSync(dataDir);
    fs.writeFileSync(file(), "not json");
    const production = freshConfig({ production: true });
    expect(applySavedApp(production)).toBe(false);
    expect(production.github_app_id).toBeUndefined();
  });

  it("keeps the saved callback URL, and none for older files", () => {
    saveApp(dataDir, { ...SAVED, callback_url: "http://127.0.0.1:3000/auth/github/callback" });
    const config = freshConfig();
    applySavedApp(config);
    expect(config.github_app_callback_url).toBe("http://127.0.0.1:3000/auth/github/callback");

    saveApp(dataDir, SAVED);
    const older = freshConfig();
    applySavedApp(older);
    expect(older.github_app_callback_url).toBe("");
  });

  it("records a callback URL a sign-in came back to, only for the App saved here", () => {
    const old = "http://127.0.0.1:3000/auth/github/callback";
    const tailnet = "https://laptop.tail1234.ts.net/auth/github/callback";
    saveApp(dataDir, { ...SAVED, callback_url: old });
    const config = freshConfig();
    applySavedApp(config);
    expect(rememberCallbackUrl(config, old)).toBe(false);
    expect(rememberCallbackUrl(config, tailnet)).toBe(true);
    expect(config.github_app_callback_url).toBe(tailnet);
    expect(JSON.parse(fs.readFileSync(file(), "utf8"))).toMatchObject({
      ...SAVED,
      callback_url: tailnet,
    });
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);

    // An App from the environment (no saved callback URL), and production, are left alone
    expect(rememberCallbackUrl(freshConfig({ github_app_id: "9" }), old)).toBe(false);
    const production = { ...config, production: true };
    expect(rememberCallbackUrl(production, old)).toBe(false);
    expect(JSON.parse(fs.readFileSync(file(), "utf8")).callback_url).toBe(tailnet);
  });

  it("stops on a broken file without showing its contents", () => {
    fs.mkdirSync(dataDir);
    fs.writeFileSync(file(), JSON.stringify({ ...SAVED, pem: "" }));
    expect(() => applySavedApp(freshConfig())).toThrow(
      /^GitHub App file \S+ is not valid\. Delete/,
    );
  });
});
