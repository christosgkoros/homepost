const express = require("express");
const { webClientMetadata, publicJwks } = require("../util/bluesky/oauth");

// The two documents atproto authorization servers fetch about this app: its client metadata
// (the client_id URL) and its public key. Both are public GETs, so they sit before sessions
// and sign-in in app.js, and both are 404 while BLUESKY_OAUTH_PRIVATE_KEY is unset.
//
// key: a promise of the signing Key (util/bluesky/oauth.js loadKey), or null without one
function createBlueskyOAuthRouter({ key }) {
  const router = express.Router();
  if (!key) return router; //every path falls through to the app's 404

  const origin = (req) => `${req.protocol}://${req.get("host")}`;
  const cached = (res) => res.set("Cache-Control", "public, max-age=600");

  router.get("/client-metadata.json", (req, res) => {
    cached(res).json(webClientMetadata(origin(req)));
  });

  router.get("/jwks.json", async (req, res, next) => {
    try {
      cached(res).json(publicJwks(await key));
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createBlueskyOAuthRouter };
