const express = require("express");
const { isAuthenticated } = require("../auth/isAuthenticated");
const { revokeMastodonToken, disconnectMastodon } = require("./mastodon");
const { disconnectOpenRouter } = require("./openrouter");
const { disconnectBluesky } = require("./bluesky");
const { limiters } = require("../util/rateLimit");
const { SCOPE: MASTODON_SCOPE } = require("../util/mastodon");
const { DEFAULT_MODEL } = require("../util/ai");

// The account page: every connection the service holds for the user, when each was last used,
// a disconnect for each, and deleting the account. app.locals.account is db/account.js,
// app.locals.settings db/settings.js, app.locals.mastodonStore db/mastodon.js and
// app.locals.githubApp util/githubApp.js (set in app.js, stubbed in tests).
// Nothing about the user is logged except their numeric id.
const INSTALLATIONS_URL = "https://github.com/settings/installations";
const router = express.Router();
router.use(limiters.pages, isAuthenticated);

// Shown after /account/<connection>/disconnect redirects back with ?disconnected=<connection>
const DISCONNECTED = {
  repo: "Blog repository disconnected. Uninstall the GitHub App on GitHub to remove its access.",
  mastodon: "Mastodon disconnected.",
  openrouter: "OpenRouter disconnected. Revoke the key on OpenRouter too.",
};

// What the App installation was granted, or null when GitHub couldn't be asked
async function repoPermissions(req, installationId) {
  try {
    const permissions = await req.app.locals.githubApp.getInstallationPermissions(installationId);
    return Object.entries(permissions).map(([name, level]) => `${name}: ${level}`);
  } catch (err) {
    console.error(`GitHub App permissions lookup failed for user ${req.user.id}: ${err.message}`);
    return null;
  }
}

router.get("/", async (req, res, next) => {
  const { settings, mastodonStore } = req.app.locals;
  try {
    const publishing = await settings.get(req.user.id);
    const repo = publishing?.repoFullName
      ? {
          fullName: publishing.repoFullName,
          lastUsedAt: publishing.repoLastUsedAt,
          permissions: await repoPermissions(req, publishing.installationId),
        }
      : null;
    const mastodon = await mastodonStore.getConnection(req.user.id);
    const openrouter = await settings.getOpenRouterConnection(req.user.id);
    const outcome = req.query.disconnected;
    res.render("account", {
      pageTitle: "Account",
      repo,
      mastodon: mastodon && { ...mastodon, scope: MASTODON_SCOPE },
      openrouter: openrouter && { ...openrouter, model: publishing?.aiModel || DEFAULT_MODEL },
      notice: Object.hasOwn(DISCONNECTED, outcome) ? DISCONNECTED[outcome] : undefined,
      installationsUrl: INSTALLATIONS_URL,
    });
  } catch (err) {
    next(err);
  }
});

// Each disconnect, under the same rate limit as its /settings route where it has one
const DISCONNECTS = {
  repo: [(req) => req.app.locals.settings.clearRepo(req.user.id)],
  mastodon: [disconnectMastodon, limiters.mastodon],
  openrouter: [disconnectOpenRouter, limiters.openrouter],
};

for (const [name, [disconnect, ...limits]] of Object.entries(DISCONNECTS)) {
  router.post(`/${name}/disconnect`, ...limits, async (req, res, next) => {
    try {
      await disconnect(req);
    } catch (err) {
      console.error(`Disconnecting ${name} failed for user ${req.user.id}`);
      return next(err);
    }
    res.redirect(`/account?disconnected=${name}`);
  });
}

// Revokes what the user connected, best effort: a network that can't be reached must not stop
// the deletion. The stored tokens and keys go with the users row (see db/account.js).
async function revokeConnections(req) {
  try {
    await revokeMastodonToken(req);
  } catch (err) {
    console.error(`Mastodon revocation failed for user ${req.user.id}: ${err.message}`);
  }
  // OpenRouter: its key-management API needs a provisioning key, so the user's own key can't be
  // revoked from here; it is deleted with the rest of their secrets.
  try {
    await disconnectBluesky(req);
  } catch (err) {
    console.error(`Bluesky revocation failed for user ${req.user.id}: ${err.message}`);
  }
}

// The confirmation step
router.get("/delete", (req, res) => {
  res.render("account-delete", { pageTitle: "Delete account" });
});

router.post("/delete", async (req, res, next) => {
  const userId = req.user.id;
  try {
    await revokeConnections(req);
    await req.app.locals.account.deleteUser(userId);
  } catch (err) {
    console.error(`Account deletion failed for user ${userId}`);
    return next(err);
  }
  console.log(`Deleted account of user ${userId}`);

  // Signed out: the session row is already gone, so this only drops it from the request
  req.session.destroy((err) => {
    if (err) console.error(`Session cleanup after deleting user ${userId} failed`);
    req.user = null;
    res.locals.user = null;
    res.locals.csrfToken = undefined;
    res.clearCookie("connect.sid");
    res.render("account-deleted", {
      pageTitle: "Account deleted",
      installationsUrl: INSTALLATIONS_URL,
    });
  });
});

module.exports = router;
module.exports.INSTALLATIONS_URL = INSTALLATIONS_URL;
