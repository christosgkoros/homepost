// The app's side of atproto OAuth as a confidential client: its signing key, the client
// metadata document and JWKS that authorization servers fetch, and a per-user client factory.
//
// The key comes from BLUESKY_OAUTH_PRIVATE_KEY as a private ES256 JWK (JSON, with a `kid`).
// Without it there is no client and the Bluesky features stay hidden.
//
// Metadata is built from the request origin, as Mastodon's redirect URI is. On a loopback host
// (local development) the client is atproto's loopback client instead: client_id
// http://localhost, redirect to 127.0.0.1, no client authentication.
const { SCOPE, buildClient: defaultBuildClient } = require("./client");

const METADATA_PATH = "/oauth/bluesky/client-metadata.json";
const JWKS_PATH = "/oauth/bluesky/jwks.json";
const CALLBACK_PATH = "/oauth/bluesky/callback";

const PRIVATE_MEMBERS = ["d", "p", "q", "dp", "dq", "qi", "k", "oth"];
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Parses BLUESKY_OAUTH_PRIVATE_KEY. Empty → null; anything but a private P-256 JWK with a kid
 * throws, so a broken key stops the app at startup instead of failing at the first connect.
 * The error never includes the value.
 */
function parsePrivateKey(raw) {
  if (!raw || !String(raw).trim()) return null;
  let jwk;
  try {
    jwk = JSON.parse(raw);
  } catch {
    throw new Error("BLUESKY_OAUTH_PRIVATE_KEY must be a JSON Web Key");
  }
  if (!jwk || typeof jwk !== "object" || jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.d) {
    throw new Error("BLUESKY_OAUTH_PRIVATE_KEY must be a private ES256 (P-256) JWK");
  }
  if (typeof jwk.kid !== "string" || !jwk.kid) {
    throw new Error("BLUESKY_OAUTH_PRIVATE_KEY needs a kid");
  }
  return jwk;
}

// The JWK as an @atproto/jwk Key, for buildClient and the JWKS
async function loadKey(jwk) {
  const { JoseKey } = require("@atproto/oauth-client-node");
  return JoseKey.fromJWK({ ...jwk, alg: jwk.alg || "ES256" }, jwk.kid);
}

// { keys: [the public key] }, with private members removed even if the library left any
function publicJwks(key) {
  const jwk = { ...key.publicJwk };
  for (const member of PRIVATE_MEMBERS) delete jwk[member];
  return { keys: [jwk] };
}

function isLoopback(origin) {
  const { protocol, hostname } = new URL(origin);
  return protocol === "http:" && LOOPBACK_HOSTS.has(hostname);
}

const COMMON = {
  client_name: "Homepost",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  scope: SCOPE,
  dpop_bound_access_tokens: true,
};

// atproto's loopback client for local development: http://localhost, redirect to 127.0.0.1
function loopbackClientMetadata(origin) {
  const { port } = new URL(origin);
  const redirectUri = `http://127.0.0.1${port ? `:${port}` : ""}${CALLBACK_PATH}`;
  const query = new URLSearchParams({ redirect_uri: redirectUri, scope: SCOPE });
  return {
    ...COMMON,
    client_id: `http://localhost?${query}`,
    redirect_uris: [redirectUri],
    application_type: "native",
    token_endpoint_auth_method: "none",
  };
}

// The confidential client served at METADATA_PATH, whose URL is its client_id
function webClientMetadata(origin) {
  return {
    ...COMMON,
    client_id: `${origin}${METADATA_PATH}`,
    client_uri: origin,
    redirect_uris: [`${origin}${CALLBACK_PATH}`],
    application_type: "web",
    token_endpoint_auth_method: "private_key_jwt",
    token_endpoint_auth_signing_alg: "ES256",
    jwks_uri: `${origin}${JWKS_PATH}`,
  };
}

/** The client for the app at origin (e.g. https://homepost.example or http://127.0.0.1:3000) */
function clientMetadata(origin) {
  return isLoopback(origin) ? loopbackClientMetadata(origin) : webClientMetadata(origin);
}

/**
 * blueskyClientFor(userId, origin) → a NodeOAuthClient whose stores only see that user's rows.
 * @param {object} options
 * @param {Promise<object>|object} options.key the Key from loadKey (or a promise of it)
 * @param {object} options.store db/bluesky.js
 * @param {Function} [options.buildClient] util/bluesky/client.js; override only in tests
 */
function createClientFactory({ key, store, buildClient = defaultBuildClient }) {
  return async function blueskyClientFor(userId, origin) {
    if (userId == null) throw new TypeError("blueskyClientFor needs a user id");
    return buildClient({
      key: await key,
      stateStore: store.stateStore(userId),
      sessionStore: store.sessionStore(userId),
      requestLock: store.requestLock,
      clientMetadata: clientMetadata(origin),
    });
  };
}

module.exports = {
  METADATA_PATH,
  JWKS_PATH,
  CALLBACK_PATH,
  parsePrivateKey,
  loadKey,
  publicJwks,
  clientMetadata,
  webClientMetadata,
  loopbackClientMetadata,
  createClientFactory,
};
