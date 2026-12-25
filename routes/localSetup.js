const createError = require("http-errors");
const express = require("express");
const { createState, stateMatches } = require("../auth/github");
const { installUrl } = require("../util/githubApp");
const { limiters } = require("../util/rateLimit");
const {
  NEW_APP_URL,
  applySavedApp,
  buildManifest,
  callbackUrl,
  convertManifest,
  saveApp,
} = require("../util/localGitHubApp");

// Running it for yourself: with no GitHub App configured outside production, every page sends
// the user to /setup/local, which creates one from a manifest in one click. In production these
// routes are 404 and the data folder is never touched.
function createLocalSetupRouter({ config, fetch = globalThis.fetch }) {
  const router = express.Router();
  const configured = () => Boolean(config.github_app_id);
  const origin = (req) => config.public_url || `${req.protocol}://${req.get("host")}`;

  router.use("/setup/local", (req, res, next) => {
    if (config.production) return next(createError(404));
    if (configured()) return res.redirect("/");
    next();
  });

  router.get("/setup/local", limiters.pages, (req, res) => {
    const state = createState();
    req.session.localSetupState = state;
    const action = new URL(NEW_APP_URL);
    action.searchParams.set("state", state);
    res.render("setup-local", {
      pageTitle: "Create your GitHub App",
      action: action.toString(),
      manifest: JSON.stringify(buildManifest({ origin: origin(req) })),
    });
  });

  // GitHub's redirect_url: trade the one-time code for the App's credentials and save them
  router.get("/setup/local/callback", limiters.signIn, async (req, res, next) => {
    const expected = req.session.localSetupState;
    delete req.session.localSetupState; //each state is good for one callback only
    const refuse = (status, message) =>
      res.status(status).render("error", { status, message, error: {} });
    if (!stateMatches(expected, req.query.state)) {
      return refuse(403, "That link has expired. Start again from this page's first step.");
    }
    if (typeof req.query.code !== "string" || !req.query.code) {
      return refuse(400, "GitHub didn't send the new App back. Try again.");
    }
    let app;
    try {
      app = await convertManifest({ code: req.query.code, fetch });
    } catch (err) {
      console.error(`Creating the GitHub App failed: ${err.message}`); //status only, no body
      return refuse(502, "GitHub didn't create the App. Try again.");
    }
    // GitHub sent the user back to the manifest's redirect_url, on the same origin as its
    // callback URL, so that is the callback URL the App has now
    app.callback_url = callbackUrl(origin(req));
    try {
      saveApp(config.data_dir, app);
    } catch (err) {
      return next(err);
    }
    applySavedApp(config, app);
    // Install it on the blog repo; GitHub then sends the user to /setup/github, to sign in
    res.redirect(installUrl(app.slug));
  });

  // Everything else waits until there is an App (static files are served before this)
  router.use((req, res, next) => {
    if (config.production || configured() || req.path === "/healthz") return next();
    res.redirect("/setup/local");
  });

  return router;
}

module.exports = { createLocalSetupRouter };
