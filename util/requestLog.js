const morgan = require("morgan");

//the request path without its query string: OAuth callbacks carry one-time codes and state in it
morgan.token("path", (req) => (req.originalUrl || req.url || "").split("?")[0]);

//production: one plain line per request, without IP address, user agent, referrer or cookies
const PRODUCTION_FORMAT = ":method :path :status :response-time ms - :res[content-length]";

//morgan's `dev` format with :path in place of :url, coloured by status
const compiledDev = {};
function developmentFormat(tokens, req, res) {
  const status = res.headersSent ? res.statusCode : undefined;
  const color =
    status >= 500 ? 31 : status >= 400 ? 33 : status >= 300 ? 36 : status >= 200 ? 32 : 0;
  if (!compiledDev[color]) {
    compiledDev[color] = morgan.compile(
      `\x1b[0m:method :path \x1b[${color}m:status\x1b[0m :response-time ms - :res[content-length]\x1b[0m`,
    );
  }
  return compiledDev[color](tokens, req, res);
}

/**
 * The request logger: `production` picks the plain format; `stream` defaults to stdout.
 * @param {{ production?: boolean, stream?: { write(line: string): void } }} [options]
 */
function createRequestLogger({ production = false, stream } = {}) {
  return morgan(production ? PRODUCTION_FORMAT : developmentFormat, stream ? { stream } : {});
}

module.exports = { createRequestLogger };
