// fetch-like helper for URLs that users supply (Mastodon instances, AI base URLs).
//
// Guards against server-side request forgery:
// - https: only
// - the host is resolved once and every address is checked; loopback, private, link-local,
//   CGNAT, multicast, unspecified, reserved and IPv4-mapped IPv6 addresses are refused
// - the connection is pinned to the checked address with a custom `lookup`, so a second DNS
//   answer (DNS rebinding) can't swap it; TLS still verifies the certificate for the hostname
// - redirects are refused, not followed
// - the whole request has a timeout and the response body has a size cap
//
// It resolves to a standard `Response` with the body already buffered.
const dns = require("node:dns");
const https = require("node:https");
const net = require("node:net");

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 1024 * 1024;

class SafeFetchError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SafeFetchError";
    this.code = code;
  }
}

const blockedV4 = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], // "this network", includes the unspecified address
  ["10.0.0.0", 8], // private (RFC 1918)
  ["100.64.0.0", 10], // carrier-grade NAT (RFC 6598)
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, includes cloud metadata 169.254.169.254
  ["172.16.0.0", 12], // private (RFC 1918)
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16], // private (RFC 1918)
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, includes broadcast
]) {
  blockedV4.addSubnet(address, prefix, "ipv4");
}

// IPv6 is an allowlist: only global unicast (2000::/3) is reachable. That alone excludes the
// unspecified address, loopback, IPv4-mapped and -compatible addresses (::/8), unique-local
// (fc00::/7), link-local (fe80::/10) and multicast (ff00::/8).
const globalV6 = new net.BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new net.BlockList();
for (const [address, prefix] of [
  ["2001::", 32], // Teredo, can tunnel to arbitrary IPv4
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4, embeds an IPv4 address that may be private
]) {
  blockedV6.addSubnet(address, prefix, "ipv6");
}

// True when the server must not connect to this IP address
function isBlockedAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return blockedV4.check(address, "ipv4");
  if (family === 6) {
    return !globalV6.check(address, "ipv6") || blockedV6.check(address, "ipv6");
  }
  return true;
}

function parseUrl(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new SafeFetchError("bad_url", "Invalid URL");
  }
  if (url.protocol !== "https:") {
    throw new SafeFetchError("bad_url", "Only https: URLs are allowed");
  }
  if (url.username || url.password) {
    throw new SafeFetchError("bad_url", "URLs with credentials are not allowed");
  }
  return url;
}

// Resolves the hostname and returns one checked address to connect to. Every address the
// name resolves to must be allowed, so a mixed answer can't slip a private one through.
async function resolveSafeAddress(hostname) {
  const literal = hostname.replace(/^\[(.*)\]$/, "$1");
  const family = net.isIP(literal);
  let addresses;
  if (family) {
    addresses = [{ address: literal, family }];
  } else {
    try {
      addresses = await dns.promises.lookup(hostname, { all: true, verbatim: true });
    } catch {
      throw new SafeFetchError("dns", `Could not resolve ${hostname}`);
    }
  }
  if (addresses.length === 0) {
    throw new SafeFetchError("dns", `Could not resolve ${hostname}`);
  }
  if (addresses.some(({ address }) => isBlockedAddress(address))) {
    throw new SafeFetchError("blocked_address", `${hostname} resolves to a blocked address`);
  }
  return addresses[0];
}

function toHeaders(nodeHeaders) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(nodeHeaders)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  return headers;
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

/**
 * @param {string} input https URL
 * @param {object} [options]
 * @param {string} [options.method] defaults to GET
 * @param {Record<string, string>} [options.headers]
 * @param {string|Buffer|Uint8Array} [options.body]
 * @param {number} [options.timeoutMs] whole request, including DNS and body; default 10 s
 * @param {number} [options.maxBytes] response body cap; default 1 MB
 * @returns {Promise<Response>}
 */
async function safeFetch(input, options = {}) {
  const {
    method = "GET",
    headers = {},
    body,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBytes = DEFAULT_MAX_BYTES,
  } = options;
  const url = parseUrl(input);

  return new Promise((resolve, reject) => {
    let req;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const fail = (error) => {
      finish(reject, error);
      if (req) req.destroy();
    };
    const timer = setTimeout(
      () => fail(new SafeFetchError("timeout", `Request timed out after ${timeoutMs} ms`)),
      timeoutMs,
    );

    resolveSafeAddress(url.hostname).then(({ address, family }) => {
      if (settled) return;
      const requestHeaders = { ...headers };
      const payload = body === undefined ? undefined : Buffer.from(body);
      if (payload) requestHeaders["content-length"] = String(payload.length);

      const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
      req = https.request(
        {
          protocol: "https:",
          hostname,
          port: url.port || 443,
          path: `${url.pathname}${url.search}`,
          method,
          headers: requestHeaders,
          // SNI and certificate checks use the hostname; SNI can't carry an IP literal
          servername: net.isIP(hostname) ? undefined : hostname,
          // A fresh agent per request so no pooled socket to another address is reused
          agent: false,
          // Pin the connection to the address that was checked above
          lookup: (_host, lookupOptions, callback) => {
            if (lookupOptions && lookupOptions.all) callback(null, [{ address, family }]);
            else callback(null, address, family);
          },
        },
        (res) => {
          const status = res.statusCode;
          if (status >= 300 && status < 400) {
            res.resume();
            fail(new SafeFetchError("redirect", `Refusing to follow a redirect (HTTP ${status})`));
            return;
          }
          const declared = Number(res.headers["content-length"]);
          if (Number.isFinite(declared) && declared > maxBytes) {
            fail(new SafeFetchError("too_large", `Response is larger than ${maxBytes} bytes`));
            return;
          }
          const chunks = [];
          let size = 0;
          res.on("data", (chunk) => {
            size += chunk.length;
            if (size > maxBytes) {
              fail(new SafeFetchError("too_large", `Response is larger than ${maxBytes} bytes`));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            const buffer = Buffer.concat(chunks);
            finish(
              resolve,
              new Response(NULL_BODY_STATUSES.has(status) ? null : buffer, {
                status,
                statusText: res.statusMessage,
                headers: toHeaders(res.headers),
              }),
            );
          });
          res.on("error", fail);
        },
      );
      req.on("error", (error) =>
        fail(new SafeFetchError("network", `Request failed: ${error.code || error.message}`)),
      );
      req.end(payload);
    }, fail);
  });
}

module.exports = safeFetch;
module.exports.safeFetch = safeFetch;
module.exports.isBlockedAddress = isBlockedAddress;
module.exports.SafeFetchError = SafeFetchError;
module.exports.DEFAULT_TIMEOUT_MS = DEFAULT_TIMEOUT_MS;
module.exports.DEFAULT_MAX_BYTES = DEFAULT_MAX_BYTES;
