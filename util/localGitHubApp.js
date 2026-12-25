const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { writeSecretsFile } = require("./localSecrets");

// Running it for yourself: outside production, the GitHub App is created from a manifest
// (routes/localSetup.js) and kept in <data folder>/github-app.json (mode 0600). config.js fills
// the GitHub App settings from it when the environment sets no GITHUB_APP_ID. Production never
// reads or writes this file.
// https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest

const FILE_NAME = "github-app.json";
const NEW_APP_URL = "https://github.com/settings/apps/new";
const CONVERSION_URL = "https://api.github.com/app-manifests";
const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024; //a conversion (with its PEM) is a few kilobytes
const MAX_NAME_LENGTH = 34; //GitHub's limit on App names

// The saved fields and the config fields they fill. webhook_secret may be null (webhooks are off).
const FIELDS = {
  id: "github_app_id",
  slug: "github_app_slug",
  client_id: "github_app_client_id",
  client_secret: "github_app_client_secret",
  webhook_secret: "github_app_webhook_secret",
  pem: "github_app_private_key",
};

const appFile = (dataDir) => path.join(dataDir, FILE_NAME);

/** @param {string} origin */
const callbackUrl = (origin) => `${origin}/auth/github/callback`;

// Where the App's settings are on github.com. The manifest flow starts at NEW_APP_URL, under the
// user's own account, so the App always belongs to it.
/** @param {string} slug */
const appSettingsUrl = (slug) => `https://github.com/settings/apps/${encodeURIComponent(slug)}`;

// The manifest posted to GitHub. origin is PUBLIC_URL when set, else the request's own.
/** @param {{ origin: string, hostname?: string }} options */
function buildManifest({ origin, hostname = os.hostname() }) {
  const name = `Homepost (${hostname.split(".")[0]})`;
  return {
    name: name.length > MAX_NAME_LENGTH ? `${name.slice(0, MAX_NAME_LENGTH - 1)})` : name,
    url: origin,
    // GitHub can't reach a local machine, so webhooks stay off
    hook_attributes: { url: `${origin}/webhooks/github`, active: false },
    redirect_url: `${origin}/setup/local/callback`,
    callback_urls: [callbackUrl(origin)],
    setup_url: `${origin}/setup/github`,
    setup_on_update: true,
    public: false,
    default_permissions: { contents: "write", metadata: "read" },
    default_events: ["installation", "installation_repositories"],
  };
}

// The response body as text, refused past maxBytes so a broken reply can't fill memory
/** @param {Response} res @param {number} maxBytes */
async function readLimited(res, maxBytes) {
  if (!res.body) return "";
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("GitHub's reply was too large");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

const isText = (value) => typeof value === "string" && value.length > 0;

// Only what the file keeps, or null when something it needs is missing
function pickApp(body) {
  if (!body || typeof body !== "object") return null;
  const app = {
    id: String(body.id ?? ""),
    slug: body.slug,
    client_id: body.client_id,
    client_secret: body.client_secret,
    webhook_secret: isText(body.webhook_secret) ? body.webhook_secret : null,
    pem: body.pem,
    owner_login: body.owner?.login ?? body.owner_login,
  };
  // The sign-in callback URL the manifest set, saved with the App (routes/localSetup.js) so
  // /settings can say when PUBLIC_URL no longer matches it. Older files have none.
  if (isText(body.callback_url)) app.callback_url = body.callback_url;
  const required = ["id", "slug", "client_id", "client_secret", "pem", "owner_login"];
  return /^\d+$/.test(app.id) && required.every((name) => isText(app[name])) ? app : null;
}

// Trades the code GitHub sent back for the new App's credentials. A fixed GitHub URL (no SSRF
// guard needed), with a timeout and a size limit. Errors carry the status only, never the body.
/** @param {{ code: string, fetch?: typeof globalThis.fetch }} options */
async function convertManifest({ code, fetch = globalThis.fetch }) {
  const res = await fetch(`${CONVERSION_URL}/${encodeURIComponent(code)}/conversions`, {
    method: "POST",
    headers: { Accept: "application/vnd.github+json", "User-Agent": "homepost" },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`GitHub didn't create the App (${res.status})`);
  }
  let body;
  try {
    body = JSON.parse(await readLimited(res, MAX_RESPONSE_BYTES));
  } catch {
    throw new Error("GitHub's reply about the new App could not be read");
  }
  const app = pickApp(body);
  if (!app) throw new Error("GitHub's reply about the new App was missing fields");
  return app;
}

/** @param {string} dataDir @param {object} app */
function saveApp(dataDir, app) {
  writeSecretsFile(appFile(dataDir), app);
}

// The saved App, or null when there is none. Throws, without the contents, when it is broken.
/** @param {string} dataDir */
function readApp(dataDir) {
  const file = appFile(dataDir);
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new Error(`GitHub App file ${file} could not be read (${err.code})`, { cause: err });
  }
  let app = null;
  try {
    app = pickApp(JSON.parse(text));
  } catch {
    //reported below
  }
  if (!app) {
    throw new Error(
      `GitHub App file ${file} is not valid. Delete it to create the App again, or set GITHUB_APP_ID and the other GITHUB_APP_ settings yourself.`,
    );
  }
  return app;
}

// Fills the GitHub App settings from the saved App when the environment sets no GITHUB_APP_ID,
// outside production. Environment values always win, field by field. GITHUB_ALLOWED_LOGINS
// defaults to the App's owner, so only the person who created it can sign in.
/** @param {Record<string, any>} config @param {object | null} [app] */
function applySavedApp(config, app = undefined) {
  if (config.production || config.github_app_id) return false;
  const saved = app === undefined ? readApp(config.data_dir) : app;
  if (!saved) return false;
  for (const [name, setting] of Object.entries(FIELDS)) {
    if (!config[setting] && saved[name]) config[setting] = saved[name];
  }
  //only ever from the file: GitHub isn't asked, and Apps set in the environment are left alone
  config.github_app_callback_url = saved.callback_url || "";
  if (!config.github_allowed_logins?.length) {
    config.github_allowed_logins = [saved.owner_login.toLowerCase()];
  }
  return true;
}

// Outside production, when the App saved here has another sign-in callback URL than this origin
// (PUBLIC_URL when set, else the request's own) needs: the URL to set and where to set it.
// null when they match, or when the App's callback URL isn't known.
/** @param {Record<string, any>} config @param {string} requestOrigin */
function callbackMismatch(config, requestOrigin) {
  if (config.production || !config.github_app_callback_url || !config.github_app_slug) return null;
  const expected = callbackUrl(config.public_url || requestOrigin);
  if (config.github_app_callback_url === expected) return null;
  return {
    saved: config.github_app_callback_url,
    expected,
    settingsUrl: appSettingsUrl(config.github_app_slug),
  };
}

// After a sign-in that came back to url: GitHub only sends users to a callback URL the App has,
// so the saved App gets it, which clears the /settings notice once the App was updated. Only for
// an App saved here whose callback URL is known, outside production.
/** @param {Record<string, any>} config @param {string} url */
function rememberCallbackUrl(config, url) {
  if (config.production || !config.github_app_callback_url) return false;
  if (config.github_app_callback_url === url) return false;
  const saved = readApp(config.data_dir);
  if (!saved || saved.id !== String(config.github_app_id)) return false;
  saveApp(config.data_dir, { ...saved, callback_url: url });
  config.github_app_callback_url = url;
  return true;
}

module.exports = {
  NEW_APP_URL,
  callbackMismatch,
  rememberCallbackUrl,
  appSettingsUrl,
  applySavedApp,
  buildManifest,
  callbackUrl,
  convertManifest,
  saveApp,
};
