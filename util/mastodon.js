// Mastodon over OAuth, on whatever instance the user names.
//
// Every request goes through util/safeFetch.js, since the instance is user-supplied. Only the
// write:statuses scope is ever asked for. Errors carry the HTTP status and never a response
// body, a token or a client secret, so they are safe to log.
const net = require("node:net");
const defaultSafeFetch = require("./safeFetch");

const SCOPE = "write:statuses";
const CLIENT_NAME = "Hugo note taker";
const HOSTNAME =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

class MastodonError extends Error {
  constructor(message, { status } = {}) {
    super(message);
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
  async function request(instance, path, { method = "GET", token, values, action }) {
    const headers = { accept: "application/json" };
    let body;
    if (token) headers.authorization = `Bearer ${token}`;
    if (values) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(values).toString();
    }
    let response;
    try {
      response = await fetch(`${instance}${path}`, { method, headers, body });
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
      return await response.json();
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
   * The service's app on this instance for this redirect URI, registering it on first use.
   * @returns {Promise<{ clientId: string, clientSecret: string }>}
   */
  async function registerApp(instance, redirectUri) {
    if (!apps) throw new Error("registerApp needs the mastodon_apps store");
    const stored = await apps.findApp(instance, redirectUri);
    if (stored) return stored;
    const action = "app registration";
    const data = await request(instance, "/api/v1/apps", {
      method: "POST",
      action,
      values: { client_name: CLIENT_NAME, redirect_uris: redirectUri, scopes: SCOPE },
    });
    // If another request registered at the same time, the row saved first wins
    return apps.saveApp({
      instance,
      redirectUri,
      clientId: requireString(data.client_id, "client id", action),
      clientSecret: requireString(data.client_secret, "client secret", action),
    });
  }

  function authorizeUrl(instance, { clientId, redirectUri, state }) {
    if (!state) throw new Error("authorizeUrl needs a state");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: SCOPE,
      state,
    });
    return `${instance}/oauth/authorize?${query}`;
  }

  /** @returns {Promise<string>} the access token */
  async function exchangeCode(instance, { clientId, clientSecret, redirectUri, code }) {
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
        scope: SCOPE,
      },
    });
    return requireString(data.access_token, "access token", action);
  }

  /** @returns {Promise<{ id: string, handle: string }>} handle such as "@me@mastodon.social" */
  async function verifyCredentials(instance, token) {
    const action = "account check";
    const data = await request(instance, "/api/v1/accounts/verify_credentials", { token, action });
    const username = requireString(data.username, "username", action);
    return { id: String(data.id), handle: `@${username}@${new URL(instance).host}` };
  }

  /** @returns {Promise<{ id: string, url: string|undefined }>} the new status */
  async function postStatus(instance, token, status) {
    const action = "post";
    const data = await request(instance, "/api/v1/statuses", {
      method: "POST",
      token,
      action,
      values: { status },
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

  return { registerApp, authorizeUrl, exchangeCode, verifyCredentials, postStatus, revokeToken };
}

module.exports = { createMastodonClient, normaliseInstance, MastodonError, SCOPE };
