const fs = require("node:fs");
const path = require("node:path");
const express = require("express");

//read once: it only changes with a deploy
const SERVICE_WORKER = fs.readFileSync(
  path.join(__dirname, "..", "public", "javascripts", "sw.js"),
);

// The parts of the share target (public/site.webmanifest) the server answers. Mounted before
// the session, the body parsers, the multipart parser and the CSRF check.
// - GET /sw.js: the service worker, at the root so its scope can be /. Revalidated on every
//   load, so a deploy's new worker is picked up at once.
// - POST /share: what the service worker catches in the browser. One that reaches the server
//   (the worker isn't installed yet) can't carry a CSRF token, and its files were sent before the
//   user wrote anything, so its body is never read: the composer asks to share again.
function createShareTargetRouter() {
  const router = express.Router();
  router.get("/sw.js", (req, res) => {
    res.set("Cache-Control", "no-cache");
    res.type("text/javascript").send(SERVICE_WORKER);
  });
  router.post("/share", (req, res) => {
    res.set("Connection", "close"); //the unread body isn't waited for
    res.redirect(303, "/?share=reopen");
  });
  return router;
}

module.exports = { createShareTargetRouter };
