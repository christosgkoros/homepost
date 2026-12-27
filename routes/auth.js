const express = require("express");
const github = require("../auth/github");
const { limiters } = require("../util/rateLimit");
const { callbackUrl, rememberCallbackUrl } = require("../util/localGitHubApp");

// GitHub App sign-in. The user-to-server token is used once to read the profile, then dropped:
// it is never put in the session, the database or the logs.
function createAuthRouter({ config, users, fetch = globalThis.fetch }) {
  const router = express.Router();
  // Every OAuth route and logout, per client IP
  router.use(limiters.signIn);

  // req.protocol honours X-Forwarded-Proto (trust proxy), so this stays https behind Cloud Run.
  // Running it for yourself, PUBLIC_URL wins (such as a Tailscale Serve address), as it does in
  // the App's manifest, whatever headers the proxy in front sends.
  const redirectUri = (req) =>
    callbackUrl(
      (!config.production && config.public_url) || `${req.protocol}://${req.get("host")}`,
    );

  router.get("/github", (req, res, next) => {
    const state = github.createState();
    req.session.oauthState = state;
    req.session.save((err) => {
      if (err) return next(err);
      res.redirect(
        github.authorizeUrl({
          clientId: config.github_app_client_id,
          redirectUri: redirectUri(req),
          state,
        }),
      );
    });
  });

  router.get("/github/callback", async (req, res, next) => {
    const expected = req.session.oauthState;
    delete req.session.oauthState; //each state is good for one callback only
    if (!github.stateMatches(expected, req.query.state)) {
      return res.redirect("/login?error=state");
    }
    if (req.query.error || typeof req.query.code !== "string") {
      return res.redirect("/login?error=denied");
    }

    let profile;
    try {
      const token = await github.exchangeCode({
        clientId: config.github_app_client_id,
        clientSecret: config.github_app_client_secret,
        code: req.query.code,
        redirectUri: redirectUri(req),
        fetch,
      });
      profile = await github.fetchProfile({ token, fetch });
    } catch (err) {
      console.error(`GitHub sign-in failed: ${err.message}`);
      return res.redirect("/login?error=github");
    }

    //read per sign-in: /setup/local sets it to the new App's owner (util/localGitHubApp.js)
    const allowed = config.github_allowed_logins;
    if (allowed.length && !allowed.includes(profile.login.toLowerCase())) {
      return res.redirect("/login?error=account");
    }

    try {
      rememberCallbackUrl(config, redirectUri(req));
    } catch (err) {
      console.error(`Saving the GitHub App's callback URL failed: ${err.message}`); //not fatal
    }

    try {
      //before the upsert, so a suspended account's users row is neither created nor refreshed
      if (await users.isSuspended(profile.githubUserId)) {
        return res.redirect("/login?error=suspended");
      }
      const user = await users.upsertFromGitHub(profile);
      //signing in starts a new session: a note shared while signed out (GET /share) moves into it
      const { sharedNote } = req.session;
      req.login(user, (err) => {
        if (err) return next(err);
        if (typeof sharedNote !== "string" || !sharedNote) return res.redirect("/");
        req.session.sharedNote = sharedNote;
        res.redirect("/share");
      });
    } catch (err) {
      next(err);
    }
  });

  router.post("/logout", (req, res, next) => {
    req.logout((err) => {
      if (err) {
        return next(err);
      }
      res.redirect("/login");
    });
  });

  return router;
}

module.exports = { createAuthRouter };
