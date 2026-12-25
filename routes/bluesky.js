const express = require("express");
const { isAuthenticated } = require("../auth/isAuthenticated");
const { createState, stateMatches } = require("../auth/github");
const {
  SCOPE,
  normaliseHandle,
  supportsScope,
  grantedWithinScope,
} = require("../util/bluesky/client");
const { CALLBACK_PATH } = require("../util/bluesky/oauth");
const { createBlueskySessions } = require("../util/bluesky/session");
const { limiters } = require("../util/rateLimit");

// Connecting a Bluesky account from /settings over atproto OAuth (PAR, PKCE S256, DPoP), asking
// only for permission to create posts. Mounted at / after sessions and CSRF in app.js, because
// the callback path is fixed by the client metadata (util/bluesky/oauth.js).
//
// app.locals.blueskyClientFor(userId, origin) builds a client whose state and session stores only
// see that user's rows (db/bluesky.js), so a state started by another user is never found.
// It is null in production without BLUESKY_OAUTH_PRIVATE_KEY, and then every route is 404; the
// keyless loopback client of local development offers Bluesky only on 127.0.0.1 and [::1]
// (blueskyClientFor.offers), and the routes are 404 on any other host.
// app.locals.blueskyStore is db/bluesky.js. Tokens and keys live only in the sealed stores;
// errors from the library carry no tokens, so their messages are safe to log.
const router = express.Router();

const origin = (req) => `${req.protocol}://${req.get("host")}`;
const back = (res, outcome) => res.redirect(`/settings?bluesky=${outcome}`);

/** Whether Bluesky is offered at the host of this request */
function blueskyOffered(req) {
  const clientFor = req.app.locals.blueskyClientFor;
  if (!clientFor) return false;
  return typeof clientFor.offers === "function" ? clientFor.offers(origin(req)) : true;
}

/**
 * Outside production on http://localhost, where the loopback client can't finish (its callback
 * goes to 127.0.0.1, which has no session cookie from localhost): the address to open instead.
 * Otherwise null.
 */
function loopbackAddressHint(req) {
  if (req.app.get("env") === "production") return null;
  const { protocol, hostname, port } = new URL(origin(req));
  if (protocol !== "http:" || hostname !== "localhost") return null;
  return `http://127.0.0.1${port ? `:${port}` : ""}`;
}

function enabled(req, res, next) {
  if (!blueskyOffered(req)) return next("router");
  next();
}

const guards = [enabled, limiters.pages, isAuthenticated, limiters.bluesky];

router.post("/settings/bluesky/connect", guards, async (req, res) => {
  const handle = normaliseHandle(req.body.handle);
  if (!handle) return back(res, "handle");

  let url;
  let did;
  try {
    const client = await req.app.locals.blueskyClientFor(req.user.id, origin(req));
    const { identityInfo, metadata } = await client.oauthResolver.resolveFromIdentity(handle);
    // The handle must resolve to a DID whose document claims it back
    if (identityInfo.handle !== handle) return back(res, "handle");
    if (!supportsScope(metadata)) return back(res, "scope");
    did = identityInfo.did;
    const state = createState();
    url = await client.authorize(handle, { scope: SCOPE, state });
    req.session.blueskyOAuth = { state, userId: String(req.user.id), did, handle };
  } catch (err) {
    console.error(`Bluesky connect failed: ${err.message}`);
    return back(res, "failed");
  }
  req.session.save((err) => {
    if (err) {
      console.error(`Bluesky connect failed: ${err.message}`);
      return back(res, "failed");
    }
    res.redirect(url.toString());
  });
});

// The library's messages for a state it has never stored (or already used) for this user
const UNKNOWN_STATE = /^(Unknown authorization session|Missing "state")/;

router.get(CALLBACK_PATH, guards, async (req, res) => {
  const pending = req.session.blueskyOAuth;
  delete req.session.blueskyOAuth; //each flow is good for one callback only
  if (!pending || pending.userId !== String(req.user.id)) return back(res, "state");

  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(req.query)) {
    if (typeof value === "string") params.set(name, value);
  }

  let session;
  let state;
  try {
    const client = await req.app.locals.blueskyClientFor(req.user.id, origin(req));
    // Checks state (in this user's store) and iss, exchanges the code and saves the session
    ({ session, state } = await client.callback(params));
  } catch (err) {
    if (req.query.error === "access_denied") return back(res, "denied");
    console.error(`Bluesky callback failed: ${err.message}`);
    return back(res, UNKNOWN_STATE.test(err.message) ? "state" : "failed");
  }

  // The library saved the session already, so anything wrong from here signs it out again
  const discard = async (outcome) => {
    await session.signOut().catch((err) => {
      console.error(`Bluesky sign-out failed: ${err.message}`);
    });
    back(res, outcome);
  };
  if (!stateMatches(pending.state, state)) return discard("state");
  if (session.did !== pending.did) return discard("account");
  // Servers don't advertise parameterised scopes, so the post-only promise is checked here, on
  // what was actually granted: anything broader than SCOPE (or without the repo permission) is
  // signed out again, which revokes it
  let granted;
  try {
    ({ scope: granted } = await session.getTokenInfo(false));
  } catch (err) {
    console.error(`Bluesky connect failed: ${err.message}`);
    return discard("failed");
  }
  if (!grantedWithinScope(granted)) return discard("scope");
  try {
    await req.app.locals.blueskyStore.saveHandle(req.user.id, session.did, pending.handle);
  } catch (err) {
    console.error(`Bluesky connect failed: ${err.message}`);
    return discard("failed");
  }
  back(res, "connected");
});

// util/bluesky/session.js over this app's client factory and store
function blueskySessions(req) {
  const { blueskyClientFor: clientFor, blueskyStore: store } = req.app.locals;
  return createBlueskySessions({ clientFor, store });
}

// Revokes the token at the authorization server, best effort, then deletes the stored session
// and the connection row even when revoking failed. app.js checks the CSRF token before this.
router.post("/settings/bluesky/disconnect", guards, async (req, res, next) => {
  try {
    await blueskySessions(req).disconnectBluesky(req.user.id, origin(req));
    back(res, "disconnected");
  } catch (err) {
    next(err);
  }
});

// Revokes and deletes the signed-in user's Bluesky connection, if any. Used by routes/account.js
// when the account is deleted. Returns whether the user was connected.
async function disconnectBluesky(req) {
  if (!blueskyOffered(req)) return false;
  return blueskySessions(req).disconnectBluesky(req.user.id, origin(req));
}

module.exports = router;
module.exports.blueskyOffered = blueskyOffered;
module.exports.loopbackAddressHint = loopbackAddressHint;
module.exports.blueskySessions = blueskySessions;
module.exports.disconnectBluesky = disconnectBluesky;
