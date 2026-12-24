const { rateLimit } = require("express-rate-limit");

const FIFTEEN_MINUTES = 15 * 60 * 1000;

// Every request limit in one place. Counters live in memory, so each Cloud Run instance
// keeps its own; that is enough to stop a single client hammering the app.
const LIMITS = {
  // Sign-in page and the OAuth routes, per client IP
  signIn: { windowMs: FIFTEEN_MINUTES, limit: 30 },
  // The composer page and form, per client IP
  pages: { windowMs: FIFTEEN_MINUTES, limit: 300 },
  // Suggest (AI call) or publish (commit), per signed-in user
  publish: { windowMs: FIFTEEN_MINUTES, limit: 30 },
  // Composer posts (they can carry photos), per signed-in user, counted before the body is read
  uploads: { windowMs: FIFTEEN_MINUTES, limit: 30 },
  // Connecting or disconnecting Mastodon (each calls the instance), per signed-in user
  mastodon: { windowMs: FIFTEEN_MINUTES, limit: 20 },
  // Connecting or disconnecting OpenRouter, per signed-in user
  openrouter: { windowMs: FIFTEEN_MINUTES, limit: 20 },
  // Connecting Bluesky and its callback (each resolves the handle and calls the PDS), per user
  bluesky: { windowMs: FIFTEEN_MINUTES, limit: 20 },
  // GitHub App webhook deliveries, per client IP; generous so real deliveries are never dropped
  webhooks: { windowMs: FIFTEEN_MINUTES, limit: 120 },
};

const MESSAGE = "Too many requests. Wait a few minutes and try again.";

// Render the 429 in the normal layout, like any other error page
function tooManyRequests(req, res) {
  res.status(429).render("error", { status: 429, message: MESSAGE, error: {} });
}

// The body hasn't been read yet (the limiter runs before express.raw): drain it without keeping
// it, so the sender gets the 429 and not a reset connection
function bareTooManyRequests(req, res) {
  req.resume();
  res.status(429).end();
}

function createLimiters(limits = LIMITS) {
  const common = {
    standardHeaders: /** @type {const} */ ("draft-8"),
    legacyHeaders: false,
    handler: tooManyRequests,
  };
  return {
    signIn: rateLimit({ ...common, ...limits.signIn }),
    pages: rateLimit({ ...common, ...limits.pages }),
    publish: rateLimit({
      ...common,
      ...limits.publish,
      // Runs after isAuthenticated, so there is always a user
      keyGenerator: (req) => `user:${req.user.id}`,
    }),
    uploads: rateLimit({
      ...common,
      ...limits.uploads,
      // util/multipart.js calls it for signed-in users only
      keyGenerator: (req) => `user:${req.user.id}`,
    }),
    mastodon: rateLimit({
      ...common,
      ...limits.mastodon,
      // Runs after isAuthenticated, so there is always a user
      keyGenerator: (req) => `user:${req.user.id}`,
    }),
    openrouter: rateLimit({
      ...common,
      ...limits.openrouter,
      keyGenerator: (req) => `user:${req.user.id}`,
    }),
    bluesky: rateLimit({
      ...common,
      ...limits.bluesky,
      keyGenerator: (req) => `user:${req.user.id}`,
    }),
    // The caller is GitHub, not a browser, so a bare 429 without an HTML page
    webhooks: rateLimit({ ...common, ...limits.webhooks, handler: bareTooManyRequests }),
  };
}

const limiters = createLimiters();

module.exports = { LIMITS, MESSAGE, createLimiters, limiters, bareTooManyRequests };
