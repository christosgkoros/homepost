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
  // Connecting or disconnecting Mastodon (each calls the instance), per signed-in user
  mastodon: { windowMs: FIFTEEN_MINUTES, limit: 20 },
  // Connecting or disconnecting OpenRouter, per signed-in user
  openrouter: { windowMs: FIFTEEN_MINUTES, limit: 20 },
  // Connecting Bluesky and its callback (each resolves the handle and calls the PDS), per user
  bluesky: { windowMs: FIFTEEN_MINUTES, limit: 20 },
};

const MESSAGE = "Too many requests. Wait a few minutes and try again.";

// Render the 429 in the normal layout, like any other error page
function tooManyRequests(req, res) {
  res.status(429).render("error", { status: 429, message: MESSAGE, error: {} });
}

function createLimiters(limits = LIMITS) {
  const common = { standardHeaders: "draft-8", legacyHeaders: false, handler: tooManyRequests };
  return {
    signIn: rateLimit({ ...common, ...limits.signIn }),
    pages: rateLimit({ ...common, ...limits.pages }),
    publish: rateLimit({
      ...common,
      ...limits.publish,
      // Runs after isAuthenticated, so there is always a user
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
  };
}

const limiters = createLimiters();

module.exports = { LIMITS, MESSAGE, createLimiters, limiters };
