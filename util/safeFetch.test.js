import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Load the CommonJS modules with Node's require so the spies hit the same objects
const require = createRequire(import.meta.url);
const dns = require("node:dns");
const https = require("node:https");
const safeFetch = require("./safeFetch");
const { isBlockedAddress, SafeFetchError } = safeFetch;

const PUBLIC_V4 = "93.184.215.14";
const PUBLIC_V6 = "2606:2800:21f:cb07:6820:80da:af6b:8b2c";

// A stand-in for https.request: records the options and answers with the given response,
// or never answers when `respond` is false.
function fakeNetwork({ status = 200, headers = {}, chunks = ["ok"], respond = true } = {}) {
  const calls = [];
  vi.spyOn(https, "request").mockImplementation((options, callback) => {
    const req = new EventEmitter();
    req.destroyed = false;
    req.destroy = vi.fn(() => {
      req.destroyed = true;
    });
    req.end = vi.fn(() => {
      if (!respond) return;
      setImmediate(() => {
        const res = new PassThrough();
        res.statusCode = status;
        res.statusMessage = "";
        res.headers = headers;
        callback(res);
        (async () => {
          for (const chunk of chunks) {
            if (req.destroyed) return;
            res.write(chunk);
            await new Promise((r) => setImmediate(r));
          }
          res.end();
        })();
      });
    });
    calls.push({ options, req });
    return req;
  });
  return calls;
}

function fakeDns(...addresses) {
  return vi
    .spyOn(dns.promises, "lookup")
    .mockResolvedValue(
      addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
    );
}

describe("isBlockedAddress", () => {
  it.each([
    ["unspecified IPv4", "0.0.0.0"],
    ["this-network IPv4", "0.1.2.3"],
    ["loopback", "127.0.0.1"],
    ["loopback range", "127.255.0.9"],
    ["private 10/8", "10.1.2.3"],
    ["private 172.16/12", "172.16.0.1"],
    ["private 172.16/12 upper end", "172.31.255.255"],
    ["private 192.168/16", "192.168.1.1"],
    ["link-local / cloud metadata", "169.254.169.254"],
    ["CGNAT", "100.64.0.1"],
    ["CGNAT upper end", "100.127.255.254"],
    ["multicast", "224.0.0.1"],
    ["multicast upper end", "239.255.255.255"],
    ["reserved / broadcast", "255.255.255.255"],
    ["unspecified IPv6", "::"],
    ["loopback IPv6", "::1"],
    ["unique-local IPv6", "fc00::1"],
    ["unique-local IPv6 fd00::/8", "fd12:3456::1"],
    ["link-local IPv6", "fe80::1"],
    ["multicast IPv6", "ff02::1"],
    ["IPv4-mapped loopback", "::ffff:127.0.0.1"],
    ["IPv4-mapped metadata", "::ffff:169.254.169.254"],
    ["IPv4-mapped private, hex form", "::ffff:a00:1"],
    ["IPv4-mapped public", "::ffff:93.184.215.14"],
    ["6to4 wrapping a private address", "2002:a00:1::1"],
    ["Teredo", "2001:0:4136:e378::1"],
    ["not an IP", "example.com"],
  ])("blocks %s (%s)", (_name, address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each([
    ["public IPv4", PUBLIC_V4],
    ["public IPv4 next to 172.16/12", "172.32.0.1"],
    ["public IPv4 next to CGNAT", "100.128.0.1"],
    ["public IPv6", PUBLIC_V6],
  ])("allows %s (%s)", (_name, address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});

describe("safeFetch", () => {
  beforeEach(() => {
    vi.spyOn(dns, "lookup").mockImplementation(() => {
      throw new Error("callback dns.lookup must not be used");
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches a public address and pins the connection to it", async () => {
    const lookup = fakeDns(PUBLIC_V4);
    const calls = fakeNetwork({ headers: { "content-type": "text/plain" }, chunks: ["hel", "lo"] });

    const res = await safeFetch("https://mastodon.example/api/v1/instance?x=1");

    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain");
    expect(await res.text()).toBe("hello");
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith("mastodon.example", expect.objectContaining({ all: true }));

    const { options } = calls[0];
    expect(options).toMatchObject({
      hostname: "mastodon.example",
      servername: "mastodon.example",
      path: "/api/v1/instance?x=1",
      method: "GET",
      agent: false,
    });

    // A second resolution (DNS rebinding) can't change where the socket goes
    lookup.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    const single = vi.fn();
    options.lookup("mastodon.example", {}, single);
    expect(single).toHaveBeenCalledWith(null, PUBLIC_V4, 4);
    const all = vi.fn();
    options.lookup("mastodon.example", { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [{ address: PUBLIC_V4, family: 4 }]);
  });

  it("sends the method, headers and body", async () => {
    fakeDns(PUBLIC_V6);
    const calls = fakeNetwork();

    await safeFetch("https://ai.example/v1/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"a":1}',
    });

    const { options, req } = calls[0];
    expect(options.method).toBe("POST");
    expect(options.headers).toEqual({ "content-type": "application/json", "content-length": "7" });
    expect(req.end).toHaveBeenCalledWith(Buffer.from('{"a":1}'));
  });

  it.each(["http://mastodon.example/", "ftp://mastodon.example/", "file:///etc/passwd", "nope"])(
    "rejects the non-https URL %s without resolving it",
    async (url) => {
      const lookup = fakeDns(PUBLIC_V4);
      const calls = fakeNetwork();

      await expect(safeFetch(url)).rejects.toMatchObject({ code: "bad_url" });
      expect(lookup).not.toHaveBeenCalled();
      expect(calls).toHaveLength(0);
    },
  );

  it("rejects a hostname that resolves to a blocked address", async () => {
    fakeDns("169.254.169.254");
    const calls = fakeNetwork();

    const error = await safeFetch("https://metadata.example/").catch((e) => e);
    expect(error).toBeInstanceOf(SafeFetchError);
    expect(error.code).toBe("blocked_address");
    expect(calls).toHaveLength(0);
  });

  it("rejects a hostname when any of its addresses is blocked", async () => {
    fakeDns(PUBLIC_V4, "10.0.0.1");
    const calls = fakeNetwork();

    await expect(safeFetch("https://mixed.example/")).rejects.toMatchObject({
      code: "blocked_address",
    });
    expect(calls).toHaveLength(0);
  });

  it.each([
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://[::ffff:7f00:1]/",
    "https://10.0.0.1/",
  ])("rejects the IP literal %s", async (url) => {
    const lookup = fakeDns(PUBLIC_V4);
    const calls = fakeNetwork();

    await expect(safeFetch(url)).rejects.toMatchObject({ code: "blocked_address" });
    expect(lookup).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it("rejects when DNS fails", async () => {
    vi.spyOn(dns.promises, "lookup").mockRejectedValue(new Error("ENOTFOUND"));
    fakeNetwork();

    await expect(safeFetch("https://missing.example/")).rejects.toMatchObject({ code: "dns" });
  });

  it.each([301, 302, 307, 308])("refuses to follow an HTTP %i redirect", async (status) => {
    fakeDns(PUBLIC_V4);
    const calls = fakeNetwork({ status, headers: { location: "https://169.254.169.254/" } });

    await expect(safeFetch("https://mastodon.example/")).rejects.toMatchObject({
      code: "redirect",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].req.destroy).toHaveBeenCalled();
  });

  it("times out after 10 s by default", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fakeDns(PUBLIC_V4);
      const calls = fakeNetwork({ respond: false });

      const result = safeFetch("https://slow.example/").catch((e) => e);
      // vi.waitFor would move the fake clock, so let the DNS promise settle instead
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(calls[0].req.destroy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      const error = await result;
      expect(error.code).toBe("timeout");
      expect(calls[0].req.destroy).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("honours a custom timeout", async () => {
    fakeDns(PUBLIC_V4);
    fakeNetwork({ respond: false });

    await expect(safeFetch("https://slow.example/", { timeoutMs: 20 })).rejects.toMatchObject({
      code: "timeout",
    });
  });

  it("rejects a body over the 1 MB default cap while streaming", async () => {
    fakeDns(PUBLIC_V4);
    const chunk = Buffer.alloc(256 * 1024, "a");
    const calls = fakeNetwork({ chunks: [chunk, chunk, chunk, chunk, Buffer.from("b")] });

    await expect(safeFetch("https://big.example/")).rejects.toMatchObject({ code: "too_large" });
    expect(calls[0].req.destroy).toHaveBeenCalled();
  });

  it("accepts a body of exactly the cap", async () => {
    fakeDns(PUBLIC_V4);
    fakeNetwork({ chunks: ["12345"] });

    const res = await safeFetch("https://ok.example/", { maxBytes: 5 });
    expect(await res.text()).toBe("12345");
  });

  it("rejects early when Content-Length is over the cap", async () => {
    fakeDns(PUBLIC_V4);
    const calls = fakeNetwork({ headers: { "content-length": "6" }, chunks: [] });

    await expect(safeFetch("https://big.example/", { maxBytes: 5 })).rejects.toMatchObject({
      code: "too_large",
    });
    expect(calls[0].req.destroy).toHaveBeenCalled();
  });

  it("reports network errors without the response", async () => {
    fakeDns(PUBLIC_V4);
    const calls = fakeNetwork({ respond: false });

    const result = safeFetch("https://down.example/").catch((e) => e);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    calls[0].req.emit(
      "error",
      Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    );

    const error = await result;
    expect(error.code).toBe("network");
    expect(error.message).toBe("Request failed: ECONNREFUSED");
  });
});
