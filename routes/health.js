const express = require("express");

// GET /healthz for the uptime check: mounted before the session middleware and the request
// logger, so it starts no session, sets no cookie, isn't logged and never touches the database.
function createHealthRouter() {
  const router = express.Router();
  router.get("/healthz", (req, res) => {
    res.set("Cache-Control", "no-store");
    res.type("text/plain").send("ok");
  });
  return router;
}

module.exports = { createHealthRouter };
