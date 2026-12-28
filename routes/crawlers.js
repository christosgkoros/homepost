const express = require("express");
const createError = require("http-errors");
const { limiters: defaultLimiters } = require("../util/rateLimit");

// Paths that only make sense signed in, or in the middle of an OAuth or setup flow
const DISALLOWED = [
  "/settings",
  "/setup",
  "/account",
  "/auth",
  "/mastodon",
  "/openrouter",
  "/share",
  "/oauth",
  "/webhooks",
];

// The public, signed-out pages listed in the sitemap
const PUBLIC_PAGES = ["/", "/privacy", "/terms"];

function robotsTxt(publicUrl) {
  const lines = ["User-agent: *", "Allow: /", ...DISALLOWED.map((path) => `Disallow: ${path}`)];
  if (publicUrl) lines.push("", `Sitemap: ${publicUrl}/sitemap.xml`);
  return lines.join("\n") + "\n";
}

const escapeXml = (text) => text.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

function sitemapXml(publicUrl) {
  const urls = PUBLIC_PAGES.map((path) => `  <url><loc>${escapeXml(publicUrl + path)}</loc></url>`);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}

// GET /robots.txt and /sitemap.xml for search engines: mounted before the session middleware, so
// they need no session. config is read on each request (PUBLIC_URL can be empty).
function createCrawlersRouter({ config, limiters = defaultLimiters }) {
  const router = express.Router();
  router.get("/robots.txt", limiters.pages, (req, res) => {
    res.type("text/plain").send(robotsTxt(config.public_url));
  });
  router.get("/sitemap.xml", limiters.pages, (req, res, next) => {
    //without PUBLIC_URL there is no absolute URL to list
    if (!config.public_url) return next(createError(404));
    res.type("application/xml").send(sitemapXml(config.public_url));
  });
  return router;
}

module.exports = { createCrawlersRouter };
