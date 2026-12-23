const express = require("express");
const { isAuthenticated } = require("../auth/isAuthenticated");
const { createState, stateMatches } = require("../auth/github");
const { rememberOutcome, repeatedOutcome } = require("../util/oauthCallback");
const { createPkce } = require("../util/openrouter");
const { limiters } = require("../util/rateLimit");
const { DEFAULT_MODEL } = require("../util/ai");

const BLOG_DESCRIPTION_MAX = 300;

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
const DONE = "openrouterOAuthDone"; //the last callback's outcome, see util/oauthCallback.js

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
  if (!pending || !stateMatches(pending.state, req.query.state)) {
    return back(res, repeatedOutcome(req.session, DONE, req.query.state) || "state");
  }
  const finish = (outcome) => {
    rememberOutcome(req.session, DONE, pending.state, outcome);
    back(res, outcome);
  };
  if (typeof req.query.code !== "string" || !req.query.code) return finish("failed");

  try {
    const key = await client.exchangeCode({
      code: req.query.code,
      codeVerifier: pending.codeVerifier,
    });
    await client.keyInfo(key); //a key that doesn't work isn't stored
    await settings.saveOpenRouterKey(req.user.id, key);
  } catch (err) {
    console.error(`OpenRouter connect failed: ${err.message}`);
    return finish("failed");
  }
  finish("connected");
});

// OpenRouter has no API to revoke a key from here: the user does that on openrouter.ai.
// Also used by routes/account.js.
async function disconnectOpenRouter(req) {
  const { settings } = req.app.locals;
  await settings.deleteOpenRouterKey(req.user.id);
  await settings.clearAiModel(req.user.id);
}

router.post("/disconnect", async (req, res, next) => {
  try {
    await disconnectOpenRouter(req);
    back(res, "disconnected");
  } catch (err) {
    next(err);
  }
});

// The model and blog description form in the AI section of /settings. Invalid input saves
// nothing. A model other than the current one must be in OpenRouter's list; when the list can't
// be loaded the current model stays and nothing is saved.
router.post("/ai", async (req, res, next) => {
  const { openrouterClient: client, settings } = req.app.locals;
  try {
    if (!(await settings.hasOpenRouterKey(req.user.id))) return res.redirect("/settings#ai");
    const current = await settings.get(req.user.id);
    const parsed = parseAiForm(req.body, currentModel(current));
    if (parsed.error) return back(res, parsed.error);
    if (parsed.aiModel !== currentModel(current)) {
      let models;
      try {
        models = await client.listModels();
      } catch (err) {
        console.error(`OpenRouter model list failed: ${err.message}`);
        return back(res, "models");
      }
      if (!models.some((model) => model.id === parsed.aiModel)) return back(res, "model");
    }
    await settings.saveAi(req.user.id, {
      // The default is stored as NULL, so it follows util/ai.js DEFAULT_MODEL if that changes
      aiModel: parsed.aiModel === DEFAULT_MODEL ? null : parsed.aiModel,
      blogDescription: parsed.blogDescription,
    });
    back(res, "saved");
  } catch (err) {
    next(err);
  }
});

// The model suggestions use: the user's choice, else util/ai.js DEFAULT_MODEL
function currentModel(publishing) {
  return (publishing && publishing.aiModel) || DEFAULT_MODEL;
}

// { aiModel, blogDescription } or { error } naming a /settings?openrouter= outcome. An empty
// model keeps the current one.
function parseAiForm(body, current) {
  const { ai_model: model = "", blog_description: description = "" } = body || {};
  if (typeof model !== "string" || typeof description !== "string") return { error: "model" };
  const blogDescription = description.trim();
  if (blogDescription.length > BLOG_DESCRIPTION_MAX) return { error: "description" };
  return { aiModel: model.trim() || current, blogDescription };
}

// For the AI section of /settings: null when not connected, otherwise
// { info, models, model, blogDescription }. info is the key's label and usage, or null when
// OpenRouter couldn't be asked; models is OpenRouter's list, or null when it couldn't be loaded;
// model is the current one. The key itself isn't returned.
async function openRouterStatus(req) {
  const { openrouterClient: client, settings } = req.app.locals;
  const key = await settings.getOpenRouterKey(req.user.id);
  if (!key) return null;
  const [info, models] = await Promise.all([
    client.keyInfo(key).then(
      ({ label, usage, limit }) => ({ label, usage, limit }),
      (err) => {
        console.error(`OpenRouter key check failed: ${err.message}`);
        return null;
      },
    ),
    client.listModels().catch((err) => {
      console.error(`OpenRouter model list failed: ${err.message}`);
      return null;
    }),
  ]);
  return {
    info,
    models,
    model: currentModel(req.publishing),
    blogDescription: (req.publishing && req.publishing.blogDescription) || "",
  };
}

module.exports = router;
module.exports.openRouterStatus = openRouterStatus;
module.exports.disconnectOpenRouter = disconnectOpenRouter;
module.exports.BLOG_DESCRIPTION_MAX = BLOG_DESCRIPTION_MAX;
