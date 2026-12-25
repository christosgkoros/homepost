// Bluesky (atproto) OAuth client on top of @atproto/oauth-client-node.
//
// The library implements PAR, PKCE, DPoP, private_key_jwt and token refresh. Every HTTP
// request it makes goes through the `fetch` passed in here, which is an adapter over
// util/safeFetch.js, so handles, DID documents, PDSes and authorization servers (all chosen
// by the user) get the same SSRF guards as Mastodon instances. util/bluesky/client.test.js
// proves that by running the whole flow with `globalThis.fetch` replaced by one that throws.
//
// Handle resolution is ours too: the library's default resolver would bring its own fetch
// wrapper, so we resolve `_atproto.<handle>` TXT records with node:dns, then
// `https://<handle>/.well-known/atproto-did` through safeFetch.
const dns = require("node:dns");
const defaultSafeFetch = require("../safeFetch");

// Post-only: create app.bsky.feed.post records, and upload the images they embed, and nothing
// else. `atproto` is required by every atproto OAuth session. Never `transition:generic`, which
// grants full account access. Grammar: https://atproto.com/specs/permission
const SCOPE = "atproto repo:app.bsky.feed.post?action=create blob:image/*";

const HANDLE_TIMEOUT_MS = 3000;
const HANDLE_MAX_BYTES = 10 * 1024;
const DID_PATTERN = /^did:(?:plc:[a-z2-7]{24}|web:[a-zA-Z0-9._%-]+(?::[a-zA-Z0-9._%-]+)*)$/;

function isAtprotoDid(value) {
  return typeof value === "string" && DID_PATTERN.test(value);
}

// atproto handle syntax: https://atproto.com/specs/handle
const HANDLE_PATTERN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** "@Alice.bsky.social " → "alice.bsky.social"; anything that isn't a handle → null */
function normaliseHandle(input) {
  if (typeof input !== "string") return null;
  const handle = input.trim().replace(/^@/, "").toLowerCase();
  return handle.length <= 253 && HANDLE_PATTERN.test(handle) ? handle : null;
}

/**
 * Whether an authorization server can be asked at all: it must list the base `atproto` scope.
 * Servers don't list parameterised permissions such as repo:<collection>?action=create (bsky.social
 * lists only atproto and transition:*), so the granular scope is checked on what is granted
 * instead, by grantedWithinScope after the callback. We never ask for transition:generic.
 */
function supportsScope(metadata) {
  const supported = metadata?.scopes_supported;
  return Array.isArray(supported) && supported.includes("atproto");
}

/**
 * Whether the scope a server granted is post-only: it holds the repo permission we asked for and
 * nothing outside SCOPE (no transition:generic, nothing broader). A grant without blob:image/*
 * still counts: its posts go out without photos (util/bluesky/post.js).
 */
function grantedWithinScope(granted) {
  if (typeof granted !== "string") return false;
  const asked = new Set(SCOPE.split(" "));
  const got = granted.split(" ").filter(Boolean);
  const repo = SCOPE.split(" ").find((scope) => scope.startsWith("repo:"));
  return got.includes(repo) && got.every((scope) => asked.has(scope));
}

// fetch(Request) and fetch(URL | string, init) → safeFetch. Request bodies, including
// streamed ones, are buffered first; safeFetch sends them with a content-length.
function createSafeFetchAdapter(safeFetch = defaultSafeFetch) {
  return async function safeFetchAdapter(input, init) {
    let url;
    let method;
    let headers;
    let body;
    if (input instanceof Request && init === undefined) {
      input.signal?.throwIfAborted();
      url = input.url;
      method = input.method;
      headers = input.headers;
      body = input.body ? Buffer.from(await input.arrayBuffer()) : undefined;
    } else {
      init?.signal?.throwIfAborted();
      const request = input instanceof Request ? input : undefined;
      url = request ? request.url : String(input);
      method = init?.method || request?.method || "GET";
      headers = new Headers(init?.headers ?? request?.headers);
      const source = init && "body" in init ? init.body : request?.body;
      body = source == null ? undefined : Buffer.from(await new Response(source).arrayBuffer());
    }
    return safeFetch(url, {
      method: method.toUpperCase(),
      headers: Object.fromEntries(headers),
      body,
    });
  };
}

async function resolveHandleFromDns(handle, resolveTxt) {
  let records;
  try {
    records = await resolveTxt(`_atproto.${handle}`);
  } catch {
    return null; // no record (ENOTFOUND, ENODATA) or a DNS failure: try HTTPS next
  }
  const dids = records.map((chunks) => chunks.join("")).filter((r) => r.startsWith("did="));
  // More than one did= record is ambiguous, so it doesn't count (atproto handle spec)
  if (dids.length !== 1) return null;
  const did = dids[0].slice("did=".length);
  return isAtprotoDid(did) ? did : null;
}

async function resolveHandleFromWellKnown(handle, safeFetch) {
  try {
    const response = await safeFetch(`https://${handle}/.well-known/atproto-did`, {
      timeoutMs: HANDLE_TIMEOUT_MS,
      maxBytes: HANDLE_MAX_BYTES,
    });
    if (!response.ok) return null;
    const did = (await response.text()).split("\n")[0].trim();
    return isAtprotoDid(did) ? did : null;
  } catch {
    return null;
  }
}

// The library's HandleResolver interface: resolve(handle) → DID, or null when unresolved
/**
 * @param {object} [options]
 * @param {typeof defaultSafeFetch} [options.safeFetch]
 * @param {(name: string) => Promise<string[][]>} [options.resolveTxt]
 */
function createHandleResolver({ safeFetch = defaultSafeFetch, resolveTxt } = {}) {
  const txt = resolveTxt || ((name) => dns.promises.resolveTxt(name));
  return {
    async resolve(handle) {
      return (
        (await resolveHandleFromDns(handle, txt)) ||
        (await resolveHandleFromWellKnown(handle, safeFetch))
      );
    },
  };
}

/**
 * @param {object} options
 * @param {object|null} options.key private ES256 JWK with a `kid`, or a Key from the atproto jwk
 *   package (an "@" here would start a new JSDoc tag); null only for a client whose
 *   token_endpoint_auth_method is "none" (the loopback client)
 * @param {object} options.stateStore { get, set, del } for pending authorizations
 * @param {object} options.sessionStore { get, set, del } for sessions, keyed by DID
 * @param {import("@atproto/oauth-client-node").RuntimeLock} options.requestLock (name, fn) => fn()
 *   run under a cross-process lock
 * @param {object} options.clientMetadata client metadata document; `scope` is always SCOPE
 * @param {typeof defaultSafeFetch} [options.safeFetch] defaults to util/safeFetch.js; override
 *   only in tests
 * @param {(name: string) => Promise<string[][]>} [options.resolveTxt] defaults to node:dns;
 *   override only in tests
 * @returns {Promise<import("@atproto/oauth-client-node").NodeOAuthClient>}
 */
async function buildClient({
  key,
  stateStore,
  sessionStore,
  requestLock,
  clientMetadata,
  safeFetch = defaultSafeFetch,
  resolveTxt,
}) {
  if (!stateStore || !sessionStore) throw new TypeError("buildClient needs both stores");
  if (typeof requestLock !== "function") throw new TypeError("buildClient needs a requestLock");
  if (!clientMetadata) throw new TypeError("buildClient needs client metadata");
  // Only a client without authentication (the loopback client) runs without a key
  if (!key && clientMetadata.token_endpoint_auth_method !== "none") {
    throw new TypeError("buildClient needs a private key");
  }

  // ESM-only package; require(esm) is supported on the Node versions in .nvmrc
  const { NodeOAuthClient, JoseKey, Key } = require("@atproto/oauth-client-node");
  let keyset;
  if (key) keyset = [key instanceof Key ? key : await JoseKey.fromImportable(key, key.kid)];

  return new NodeOAuthClient({
    clientMetadata: { ...clientMetadata, scope: SCOPE },
    keyset,
    stateStore,
    sessionStore,
    requestLock,
    fetch: createSafeFetchAdapter(safeFetch),
    handleResolver: createHandleResolver({ safeFetch, resolveTxt }),
    allowHttp: false,
  });
}

module.exports = {
  SCOPE,
  buildClient,
  createSafeFetchAdapter,
  createHandleResolver,
  isAtprotoDid,
  normaliseHandle,
  supportsScope,
  grantedWithinScope,
};
