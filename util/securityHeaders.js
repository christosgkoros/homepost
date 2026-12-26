// Security headers on every response. The pages load no inline scripts or styles, so the policy
// allows only this origin, plus blob: (the composer's photo previews) and GitHub avatars.
// form-action is left out on purpose: it also applies to the redirects after a form post, and
// connecting Mastodon, Bluesky and OpenRouter, and /setup/local, all leave the site that way.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob: https://avatars.githubusercontent.com",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

const HSTS = "max-age=31536000; includeSubDomains";

/**
 * @param {{ production: boolean }} options HSTS only in production: a plain HTTP local install
 *   must not tell the browser to use HTTPS for localhost
 * @returns {import("express").RequestHandler}
 */
function securityHeaders({ production }) {
  return (req, res, next) => {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    if (production) res.setHeader("Strict-Transport-Security", HSTS);
    next();
  };
}

module.exports = { securityHeaders, CSP };
