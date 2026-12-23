const express = require("express");
const { isAuthenticated } = require("../auth/isAuthenticated");
const { createState, stateMatches } = require("../auth/github");
const { normaliseInstance } = require("../util/mastodon");
const { limiters } = require("../util/rateLimit");

// Connecting a Mastodon account from /settings, through OAuth with the write:statuses scope.
// app.locals.mastodonStore is db/mastodon.js and app.locals.mastodonClient is util/mastodon.js
// (set in app.js, stubbed in tests). Tokens are never logged or put in the session; errors from
// util/mastodon.js carry no bodies or tokens, so their messages are safe to log.
const router = express.Router();
router.use(limiters.pages, isAuthenticated);

// Owner decision: built from the request host, as routes/auth.js does
const redirectUri = (req) => `${req.protocol}://${req.get("host")}/settings/mastodon/callback`;

const back = (res, outcome) => res.redirect(`/settings?mastodon=${outcome}`);

// The form on /settings comes here first: what connecting grants, then Continue posts to
// /connect below. It calls no instance, so it sits before the Mastodon rate limit.
router.get("/connect", (req, res) => {
  let instance;
  try {
    instance = normaliseInstance(req.query.instance);
  } catch {
    return back(res, "instance");
  }
  res.render("connect", {
    pageTitle: "Connect Mastodon",
    heading: `Connect Mastodon on ${new URL(instance).host}`,
    points: [
      "Homepost will be able to post statuses, and nothing else.",
      "You can disconnect any time.",
    ],
    continueAction: "/settings/mastodon/connect",
    fields: { instance: req.query.instance },
    cancelHref: "/settings#mastodon",
  });
});

router.use(limiters.mastodon);

router.post("/connect", async (req, res) => {
  const { mastodonClient: client } = req.app.locals;
  let instance;
  try {
    instance = normaliseInstance(req.body.instance);
  } catch {
    return back(res, "instance");
  }
  let app;
  try {
    app = await client.registerApp(instance, redirectUri(req));
  } catch (err) {
    console.error(`Mastodon connect failed: ${err.message}`);
    return back(res, "failed");
  }
  const state = createState();
  req.session.mastodonOAuth = { state, instance };
  req.session.save((err) => {
    if (err) {
      console.error(`Mastodon connect failed: ${err.message}`);
      return back(res, "failed");
    }
    res.redirect(
      client.authorizeUrl(instance, {
        clientId: app.clientId,
        redirectUri: redirectUri(req),
        state,
      }),
    );
  });
});

router.get("/callback", async (req, res) => {
  const { mastodonClient: client, mastodonStore: store } = req.app.locals;
  const pending = req.session.mastodonOAuth;
  delete req.session.mastodonOAuth; //each state is good for one callback only
  if (!pending || !stateMatches(pending.state, req.query.state)) return back(res, "state");
  if (req.query.error === "access_denied") return back(res, "denied");
  if (req.query.error || typeof req.query.code !== "string") return back(res, "failed");

  const { instance } = pending;
  let app;
  let token;
  try {
    app = await client.registerApp(instance, redirectUri(req)); //the one stored at connect
    token = await client.exchangeCode(instance, {
      ...app,
      redirectUri: redirectUri(req),
      code: req.query.code,
    });
    const account = await client.verifyCredentials(instance, token);
    await store.saveConnection(req.user.id, { instance, handle: account.handle, token });
  } catch (err) {
    console.error(`Mastodon connect failed: ${err.message}`);
    // Nothing was stored, so don't leave a working token behind at the instance either
    if (token) await client.revokeToken(instance, { ...app, token }).catch(() => {});
    return back(res, "failed");
  }
  back(res, "connected");
});

// Revokes the signed-in user's token at their instance, best effort: a failure is logged (the
// message carries no token) and swallowed. Returns whether the user had a connection.
// Also used by routes/account.js when the account is deleted.
async function revokeMastodonToken(req) {
  const { mastodonClient: client, mastodonStore: store } = req.app.locals;
  const connection = await store.getConnection(req.user.id);
  if (!connection) return false;
  try {
    const token = await store.getToken(req.user.id);
    const app = await store.findApp(connection.instance, redirectUri(req));
    if (token && app) await client.revokeToken(connection.instance, { ...app, token });
  } catch (err) {
    console.error(`Mastodon token revocation failed: ${err.message}`);
  }
  return true;
}

// Revoking is best effort: the connection is deleted even when the instance can't be reached.
// Also used by routes/account.js.
async function disconnectMastodon(req) {
  if (await revokeMastodonToken(req)) {
    await req.app.locals.mastodonStore.deleteConnection(req.user.id);
  }
}

router.post("/disconnect", async (req, res, next) => {
  try {
    await disconnectMastodon(req);
    back(res, "disconnected");
  } catch (err) {
    next(err);
  }
});

module.exports = router;
module.exports.revokeMastodonToken = revokeMastodonToken;
module.exports.disconnectMastodon = disconnectMastodon;
