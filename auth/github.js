const crypto = require("node:crypto");

// GitHub App user authorization: the OAuth web flow with the App's client id and secret.
// https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app
const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const USER_URL = "https://api.github.com/user";
const TIMEOUT_MS = 10_000;

function createState() {
  return crypto.randomBytes(32).toString("base64url");
}

// Constant-time comparison of the state we stored with the one GitHub sent back
function stateMatches(expected, actual) {
  if (typeof expected !== "string" || typeof actual !== "string" || !expected) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function authorizeUrl({ clientId, redirectUri, state }) {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  return url.toString();
}

// Trades the callback code for a user-to-server token. Errors never include the response body.
async function exchangeCode({
  clientId,
  clientSecret,
  code,
  redirectUri,
  fetch = globalThis.fetch,
}) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
    }),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`GitHub token exchange failed with status ${res.status}`);
  const body = /** @type {{ access_token?: string, error?: string }} */ (await res.json());
  if (!body.access_token) {
    throw new Error(`GitHub token exchange failed: ${body.error || "no access token"}`);
  }
  return body.access_token;
}

// Reads the signed-in user's profile with the token, keeping only the fields we store
async function fetchProfile({ token, fetch = globalThis.fetch }) {
  const res = await fetch(USER_URL, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "homepost",
    },
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`GitHub user lookup failed with status ${res.status}`);
  const user = /** @type {{ id?: number, login?: string, name?: string, avatar_url?: string }} */ (
    await res.json()
  );
  if (!Number.isSafeInteger(user.id) || typeof user.login !== "string") {
    throw new Error("GitHub user lookup returned no id or login");
  }
  return {
    githubUserId: user.id,
    login: user.login,
    name: user.name || null,
    avatarUrl: user.avatar_url || null,
  };
}

module.exports = { createState, stateMatches, authorizeUrl, exchangeCode, fetchProfile };
