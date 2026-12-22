const express = require("express");
const { isAuthenticated } = require("../auth/isAuthenticated");
const { createState, stateMatches } = require("../auth/github");
const { createPkce } = require("../util/openrouter");
const { limiters } = require("../util/rateLimit");

// Connecting OpenRouter from /settings, through its OAuth PKCE flow, which hands back an API key.
// app.locals.settings is db/settings.js and app.locals.openrouterClient is util/openrouter.js
// (set in app.js, stubbed in tests). The key is never logged, rendered or put in the session; only
// the state and PKCE verifier are. Errors from util/openrouter.js carry no bodies or keys, so their
// messages are safe to log.
const router = express.Router();
router.use(limiters.pages, isAuthenticated);

// Built from the request host, as routes/mastodon.js does
const callbackUrl = (req) => `${req.protocol}://${req.get("host")}/settings/openrouter/callback`;

const back = (res, outcome) => res.redirect(`/settings?openrouter=${outcome}`);

// "Connect OpenRouter" on /settings comes here first: what connecting grants, then Continue posts
// to /connect below. It starts nothing, so it sits before the OpenRouter rate limit.
router.get("/connect", (req, res) => {
  res.render("connect", {
    pageTitle: "Connect OpenRouter",
    heading: "Connect OpenRouter",
    points: [
      "OpenRouter gives Homepost an API key, which can call AI models on your OpenRouter account. Homepost only uses it to suggest a title and tags.",
      "Suggestions are billed to your OpenRouter account: your credits, or your own provider key through OpenRouter BYOK.",
      "Your note's text is sent to the model you choose only when you ask for suggestions.",
      "You can disconnect any time, and revoke the key on OpenRouter.",
    ],
    continueAction: "/settings/openrouter/connect",
    cancelHref: "/settings#ai",
  });
});

router.use(limiters.openrouter);

router.post("/connect", (req, res) => {
  const { openrouterClient: client } = req.app.locals;
  const state = createState();
  const { codeVerifier, codeChallenge } = createPkce();
  req.session.openrouterOAuth = { state, codeVerifier };
  req.session.save((err) => {
    if (err) {
      console.error(`OpenRouter connect failed: ${err.message}`);
      return back(res, "failed");
    }
    res.redirect(client.authorizeUrl({ callbackUrl: callbackUrl(req), codeChallenge, state }));
  });
});

// OpenRouter sends no state (and no code) when the user cancels, so that ends up as "state"
router.get("/callback", async (req, res) => {
  const { openrouterClient: client, settings } = req.app.locals;
  const pending = req.session.openrouterOAuth;
  delete req.session.openrouterOAuth; //each state is good for one callback only
  if (!pending || !stateMatches(pending.state, req.query.state)) return back(res, "state");
  if (typeof req.query.code !== "string" || !req.query.code) return back(res, "failed");

  try {
    const key = await client.exchangeCode({
      code: req.query.code,
      codeVerifier: pending.codeVerifier,
    });
    await client.keyInfo(key); //a key that doesn't work isn't stored
    await settings.saveOpenRouterKey(req.user.id, key);
  } catch (err) {
    console.error(`OpenRouter connect failed: ${err.message}`);
    return back(res, "failed");
  }
  back(res, "connected");
});

// OpenRouter has no API to revoke a key from here: the user does that on openrouter.ai
router.post("/disconnect", async (req, res, next) => {
  const { settings } = req.app.locals;
  try {
    await settings.deleteOpenRouterKey(req.user.id);
    await settings.clearAiModel(req.user.id);
    back(res, "disconnected");
  } catch (err) {
    next(err);
  }
});

// For the AI section of /settings: null when not connected, otherwise { info } with the key's
// label and usage, or info null when OpenRouter couldn't be asked. The key itself isn't returned.
async function openRouterStatus(req) {
  const { openrouterClient: client, settings } = req.app.locals;
  const key = await settings.getOpenRouterKey(req.user.id);
  if (!key) return null;
  try {
    const { label, usage, limit } = await client.keyInfo(key);
    return { info: { label, usage, limit } };
  } catch (err) {
    console.error(`OpenRouter key check failed: ${err.message}`);
    return { info: null };
  }
}

module.exports = router;
module.exports.openRouterStatus = openRouterStatus;
