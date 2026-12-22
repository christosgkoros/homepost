const crypto = require("node:crypto");
const createError = require("http-errors");

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function matches(sent, expected) {
  if (typeof sent !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(sent);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// A per-session token: forms send it as _csrf (fetch calls as X-CSRF-Token), and every
// state-changing request without the session's token is refused with 403.
// Signed-out visitors get no token, so their POSTs are refused too.
// Mounted after the body parsers; /webhooks sits before it and is checked by its HMAC instead.
function csrfProtection(req, res, next) {
  if (!req.session) return next(new Error("CSRF protection needs a session"));
  if (!req.session.csrfToken && req.user) {
    req.session.csrfToken = crypto.randomBytes(32).toString("base64url");
  }
  res.locals.csrfToken = req.session.csrfToken;
  if (SAFE_METHODS.has(req.method)) return next();
  if (matches(req.body?._csrf ?? req.get("x-csrf-token"), req.session.csrfToken)) return next();
  next(createError(403, "This form has expired. Reload the page and try again."));
}

module.exports = { csrfProtection };
