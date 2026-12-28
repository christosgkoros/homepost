// In production with PUBLIC_URL set, a GET or HEAD that arrived on another host (www, or the
// *.run.app URL) gets a 301 to the same path and query on PUBLIC_URL, so search engines see one
// copy of the site. Other methods (webhooks, form posts) and the uptime check at /health are never
// redirected. config is read on each request, so tests can change it.
function canonicalHost(config) {
  return function (req, res, next) {
    if (!config.production || !config.public_url) return next();
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (req.path === "/health") return next();
    let target;
    try {
      target = new URL(config.public_url);
    } catch {
      return next(); //a malformed PUBLIC_URL redirects nothing
    }
    //Cloud Run passes on the Host header the visitor sent
    const host = (req.get("host") || "").toLowerCase();
    if (host === target.host.toLowerCase()) return next();
    //an absolute-form request target ("GET http://other/ HTTP/1.1") goes to the home page
    const path = req.originalUrl.startsWith("/") ? req.originalUrl : "/";
    res.redirect(301, config.public_url + path);
  };
}

module.exports = { canonicalHost };
