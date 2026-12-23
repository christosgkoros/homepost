const crypto = require("node:crypto");
const express = require("express");
const { limiters } = require("../util/rateLimit");

// True when signature is "sha256=<hex HMAC of body>" under secret. Constant-time comparison.
function verifySignature(secret, body, signature) {
  if (!secret || typeof signature !== "string" || !Buffer.isBuffer(body)) return false;
  const expected = Buffer.from(
    `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`,
  );
  const given = Buffer.from(signature);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// GitHub App webhooks: forget an installation or repo when the user takes the App's access away.
// Must be mounted before any body parser, so the signature is checked against the raw body.
// The limiter runs before express.raw, so a rate-limited request's body is never read.
function createWebhookRouter({ secret, settings, limiter = limiters.webhooks }) {
  const router = express.Router();

  router.post(
    "/github",
    limiter,
    express.raw({ type: () => true, limit: "1mb" }),
    async (req, res, next) => {
      if (!verifySignature(secret, req.body, req.get("X-Hub-Signature-256"))) {
        return res.status(401).end();
      }
      let payload;
      try {
        payload = JSON.parse(req.body.toString("utf8"));
      } catch {
        return res.status(400).end();
      }
      const event = req.get("X-GitHub-Event");
      const installationId = payload?.installation?.id;
      try {
        if (event === "installation" && ["deleted", "suspend"].includes(payload.action)) {
          if (installationId) await settings.clearInstallation(String(installationId));
        } else if (event === "installation_repositories" && payload.action === "removed") {
          const removed = (payload.repositories_removed || []).map((repo) => repo.id);
          if (installationId) await settings.removeRepos(String(installationId), removed);
        }
        res.status(204).end();
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}

module.exports = { createWebhookRouter, verifySignature };
