// Mastodon over OAuth, on whatever instance the user names.
//
// Every request goes through util/safeFetch.js, since the instance is user-supplied. The app asks
// for write:statuses and write:media (to attach the note's photos), plus profile where the
// instance supports it (Mastodon 4.3+), which only lets it read the connected account's own
// profile to show who is connected. Errors carry the HTTP status and never a response body, a
// token or a client secret, so they are safe to log.
const net = require("node:net");
const defaultSafeFetch = require("./safeFetch");

const SCOPE = "write:statuses write:media";
const PROFILE_SCOPES = "write:statuses write:media profile";
// What apps and connections made before photos were shared have (migration 008's default)
const LEGACY_SCOPE = "write:statuses";
const hasScope = (scopes, scope) =>
  String(scopes ?? "")
    .split(" ")
    .includes(scope);
const hasProfile = (scopes) => hasScope(scopes, "profile");
const hasMedia = (scopes) => hasScope(scopes, "write:media");

// While Mastodon processes an upload, GET /api/v1/media/:id answers 202 (206 on some versions)
const PROCESSING = new Set([202, 206]);
const POLL_INTERVAL_MS = 500;
// Mastodon's defaults, for instances that don't say
const DEFAULT_MEDIA_LIMITS = { imageSizeLimit: 10 * 1024 * 1024, maxAttachments: 4 };
// Mastodon's default limit on alt text; longer descriptions are refused
const DESCRIPTION_LIMIT = 1500;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CLIENT_NAME = "Homepost";
const HOSTNAME =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

class MastodonError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, cause?: unknown }} [options]
   */
  constructor(message, { status, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "MastodonError";
    if (status !== undefined) this.status = status;
  }
}

/**
 * Turns what a user typed (`mastodon.social`, `https://mastodon.social/`, `@me@mastodon.social`)
 * into the instance's https origin. Throws a MastodonError for anything else.
 * @param {string} input
 * @returns {string} e.g. "https://mastodon.social"
 */
function normaliseInstance(input) {
  const invalid = () => new MastodonError("Enter a Mastodon instance such as mastodon.social");
  if (typeof input !== "string") throw invalid();
  let value = input.trim();
  if (!value || /\s/.test(value)) throw invalid();

  // A handle: @user@host or user@host
  const handle = /^@?[^@/:]+@([^@/:]+)$/.exec(value);
  if (handle) value = handle[1];
  if (value.includes("@")) throw invalid();

  // Without "://" there is no scheme ("host:8443" is a host and port)
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `https://${value}`;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw invalid();
  }
  if (url.protocol !== "https:" || url.username || url.password) throw invalid();
  if (url.pathname !== "/" || url.search || url.hash) throw invalid();
  const hostname = url.hostname.replace(/\.$/, "");
  if (net.isIP(hostname.replace(/^\[(.*)\]$/, "$1")) || !HOSTNAME.test(hostname)) throw invalid();
  return `https://${hostname}${url.port ? `:${url.port}` : ""}`;
}

/**
 * @param {object} [options]
 * @param {Function} [options.fetch] fetch-like; defaults to safeFetch, override only in tests
 * @param {{ findApp: Function, saveApp: Function }} [options.apps] the mastodon_apps store
 *   (db/mastodon.js); needed only by registerApp
 */
function createMastodonClient({ fetch = defaultSafeFetch, apps } = {}) {
  // Sends a request and returns the parsed JSON body; throws without including the body
  // values is an object or a list of [name, value] pairs; form is a FormData, sent as multipart.
  // Resolves to the parsed body, or to { status, data } with withStatus.
  /**
   * @param {string} instance
   * @param {string} path
   * @param {object} options
   * @param {string} [options.method]
   * @param {string} [options.token]
   * @param {Record<string, string> | [string, string][]} [options.values]
   * @param {FormData} [options.form]
   * @param {string} options.action what the request does, for error messages
   * @param {number} [options.timeoutMs]
   * @param {boolean} [options.withStatus]
   * @returns {Promise<any>}
   */
  async function request(
    instance,
    path,
    { method = "GET", token, values, form, action, timeoutMs, withStatus = false },
  ) {
    const headers = { accept: "application/json" };
    let body;
    if (token) headers.authorization = `Bearer ${token}`;
    if (values) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(values).toString();
    } else if (form) {
      // The platform encodes the multipart body; safeFetch sends it as bytes
      const encoded = new Request("https://encode.invalid/", { method: "POST", body: form });
      headers["content-type"] = encoded.headers.get("content-type");
      body = Buffer.from(await encoded.arrayBuffer());
    }
    const options = { method, headers, body };
    if (timeoutMs !== undefined) options.timeoutMs = Math.max(1, Math.floor(timeoutMs));
    let response;
    try {
      response = await fetch(`${instance}${path}`, options);
    } catch (err) {
      throw new MastodonError(`Mastodon ${action} failed: ${err.code || "network error"}`, {
        cause: err,
      });
    }
    if (!response.ok) {
      throw new MastodonError(`Mastodon ${action} failed: HTTP ${response.status}`, {
        status: response.status,
      });
    }
    try {
      const data = await response.json();
      return withStatus ? { status: response.status, data } : data;
    } catch {
      throw new MastodonError(`Mastodon ${action} failed: the response was not JSON`, {
        status: response.status,
      });
    }
  }

  function requireString(value, what, action) {
    if (typeof value !== "string" || !value) {
      throw new MastodonError(`Mastodon ${action} failed: the response had no ${what}`);
    }
    return value;
  }

  /**
   * The scopes to ask this instance for: PROFILE_SCOPES when its OAuth metadata (Mastodon 4.3+)
   * lists the profile scope, else SCOPE. Any failure to read the metadata means SCOPE.
   * @returns {Promise<string>}
   */
  async function scopesFor(instance) {
    try {
      const data = await request(instance, "/.well-known/oauth-authorization-server", {
        action: "server metadata",
      });
      const supported = Array.isArray(data?.scopes_supported) ? data.scopes_supported : [];
      return supported.includes("profile") ? PROFILE_SCOPES : SCOPE;
    } catch {
      return SCOPE;
    }
  }

  /**
   * The service's app on this instance for this redirect URI and scopes, registering it on first
   * use. An app's scopes are fixed at registration, so each set of scopes has its own app.
   * @returns {Promise<{ clientId: string, clientSecret: string }>}
   */
  async function registerApp(instance, redirectUri, scopes = SCOPE) {
    if (!apps) throw new Error("registerApp needs the mastodon_apps store");
    const stored = await apps.findApp(instance, redirectUri, scopes);
    if (stored) return stored;
    const action = "app registration";
    const data = await request(instance, "/api/v1/apps", {
      method: "POST",
      action,
      values: { client_name: CLIENT_NAME, redirect_uris: redirectUri, scopes },
    });
    // If another request registered at the same time, the row saved first wins
    return apps.saveApp({
      instance,
      redirectUri,
      scopes,
      clientId: requireString(data.client_id, "client id", action),
      clientSecret: requireString(data.client_secret, "client secret", action),
    });
  }

  function authorizeUrl(instance, { clientId, redirectUri, state, scopes = SCOPE }) {
    if (!state) throw new Error("authorizeUrl needs a state");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: scopes,
      state,
    });
    return `${instance}/oauth/authorize?${query}`;
  }

  /** @returns {Promise<string>} the access token */
  async function exchangeCode(
    instance,
    { clientId, clientSecret, redirectUri, code, scopes = SCOPE },
  ) {
    const action = "token exchange";
    const data = await request(instance, "/oauth/token", {
      method: "POST",
      action,
      values: {
        grant_type: "authorization_code",
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        code,
        scope: scopes,
      },
    });
    return requireString(data.access_token, "access token", action);
  }

  /**
   * Needs the profile scope (or read:accounts): Mastodon refuses a write:statuses-only token.
   * @returns {Promise<{ id: string, handle: string }>} handle such as "@me@mastodon.social"
   */
  async function verifyCredentials(instance, token) {
    const action = "account check";
    const data = await request(instance, "/api/v1/accounts/verify_credentials", { token, action });
    const username = requireString(data.username, "username", action);
    return { id: String(data.id), handle: `@${username}@${new URL(instance).host}` };
  }

  // Checks that a token works without needing any scope, for tokens without profile
  async function verifyToken(instance, token) {
    await request(instance, "/api/v1/apps/verify_credentials", { token, action: "token check" });
  }

  /**
   * Who the token belongs to: the handle when it has the profile scope, else "" once the token
   * is known to work (the instance's host is shown instead).
   * @returns {Promise<string>}
   */
  async function accountHandle(instance, token, scopes) {
    if (hasProfile(scopes)) return (await verifyCredentials(instance, token)).handle;
    await verifyToken(instance, token);
    return "";
  }

  /**
   * The instance's limits for photos, from GET /api/v2/instance, with Mastodon's defaults for
   * anything it doesn't say or when it can't be read.
   * @param {string} instance
   * @param {{ timeoutMs?: number }} [options]
   * @returns {Promise<{ imageSizeLimit: number, maxAttachments: number }>}
   */
  async function mediaLimits(instance, { timeoutMs } = {}) {
    let config;
    try {
      const data = await request(instance, "/api/v2/instance", {
        action: "instance check",
        timeoutMs,
      });
      config = data?.configuration;
    } catch {
      return { ...DEFAULT_MEDIA_LIMITS };
    }
    const positive = (value, fallback) => (Number.isInteger(value) && value > 0 ? value : fallback);
    return {
      imageSizeLimit: positive(
        config?.media_attachments?.image_size_limit,
        DEFAULT_MEDIA_LIMITS.imageSizeLimit,
      ),
      maxAttachments: positive(
        config?.statuses?.max_media_attachments,
        DEFAULT_MEDIA_LIMITS.maxAttachments,
      ),
    };
  }

  /**
   * Uploads one photo with POST /api/v2/media, its alt text as the description, then waits while
   * the instance processes it (GET /api/v1/media/:id answers 202), until the deadline. Needs
   * write:media.
   * @param {string} instance
   * @param {string} token
   * @param {{ bytes: Buffer, type: string, alt?: string }} photo
   * @param {{ deadline: number, signal?: AbortSignal }} options deadline is a Date.now() time
   * @returns {Promise<string>} the media attachment's id
   */
  async function uploadMedia(instance, token, { bytes, type, alt }, { deadline, signal }) {
    const action = "media upload";
    const remaining = () => {
      signal?.throwIfAborted();
      const left = deadline - Date.now();
      if (left <= 0) throw new MastodonError(`Mastodon ${action} failed: timed out`);
      return left;
    };
    const form = new FormData();
    form.append("file", new Blob([bytes], { type }), "photo");
    const description = String(alt ?? "")
      .trim()
      .slice(0, DESCRIPTION_LIMIT);
    if (description) form.append("description", description);
    let { status, data } = await request(instance, "/api/v2/media", {
      method: "POST",
      token,
      form,
      action,
      timeoutMs: remaining(),
      withStatus: true,
    });
    const id = requireString(String(data?.id ?? ""), "media id", action);
    while (PROCESSING.has(status)) {
      await sleep(Math.min(POLL_INTERVAL_MS, remaining()));
      ({ status } = await request(instance, `/api/v1/media/${encodeURIComponent(id)}`, {
        token,
        action,
        timeoutMs: remaining(),
        withStatus: true,
      }));
    }
    return id;
  }

  /**
   * @param {object} [options]
   * @param {string[]} [options.mediaIds] uploaded photos to attach, in order
   * @returns {Promise<{ id: string, url: string|undefined }>} the new status
   */
  async function postStatus(instance, token, status, { mediaIds = [] } = {}) {
    const action = "post";
    const data = await request(instance, "/api/v1/statuses", {
      method: "POST",
      token,
      action,
      values: [
        ["status", status],
        ...mediaIds.map((id) => /** @type {[string, string]} */ (["media_ids[]", id])),
      ],
    });
    return { id: requireString(String(data.id ?? ""), "status id", action), url: data.url };
  }

  async function revokeToken(instance, { clientId, clientSecret, token }) {
    await request(instance, "/oauth/revoke", {
      method: "POST",
      action: "token revocation",
      values: { client_id: clientId, client_secret: clientSecret, token },
    });
  }

  return {
    scopesFor,
    registerApp,
    authorizeUrl,
    exchangeCode,
    verifyCredentials,
    verifyToken,
    accountHandle,
    mediaLimits,
    uploadMedia,
    postStatus,
    revokeToken,
  };
}

module.exports = {
  createMastodonClient,
  normaliseInstance,
  MastodonError,
  hasMedia,
  SCOPE,
  PROFILE_SCOPES,
  LEGACY_SCOPE,
};
