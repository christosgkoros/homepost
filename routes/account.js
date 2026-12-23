const express = require("express");
const { isAuthenticated } = require("../auth/isAuthenticated");
const { revokeMastodonToken } = require("./mastodon");
const { disconnectBluesky } = require("./bluesky");
const { limiters } = require("../util/rateLimit");

// Deleting an account. app.locals.account is db/account.js (set in app.js, stubbed in tests).
// Nothing about the user is logged except their numeric id.
const INSTALLATIONS_URL = "https://github.com/settings/installations";
const router = express.Router();
router.use(limiters.pages, isAuthenticated);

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
